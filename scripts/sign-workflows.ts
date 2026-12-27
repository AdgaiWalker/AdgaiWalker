/**
 * sign-workflows — 本地离线签名脚本：读取仓库外 Ed25519 私钥，对 content/workflows/*.md
 * 生成 manifest-signature.json（仅写入公钥、各工作流规范化哈希与 RFC 8785 签名，绝不落盘私钥）。
 *
 * 用法：
 *   pnpm workflows:sign [--key ~/.config/bot-hub/keys/iwalk-dev.pkcs8] [--key-id iwalk-2026-main]
 *                       [--updated-at 2026-12-07T06:00:00Z]
 *                       [--endorse-origin https://goodloop.si --endorse-pubkey <b64url>
 *                        --endorse-reason "..." --endorse-since 2026-12-07]
 */
import { createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bytesToBase64Url,
  canonicalizeJsonRfc8785,
  computePublicKeyFingerprint,
  signEd25519CanonicalBytes,
  validateBotNodeManifest,
  type BotNodeManifest,
  type NodeEndorsement,
} from '@walker/shared/workflow';
import { repoRoot, workflowManifestSignaturePath } from './lib/paths';
import { SITE_ORIGIN } from './lib/site';
import {
  buildUnsignedNodeManifest,
  loadWorkflowPacks,
  type WorkflowManifestSignatureFile,
} from './lib/workflows';

function getArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1 || index + 1 >= process.argv.length) return undefined;
  return process.argv[index + 1];
}

function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) return path.join(os.homedir(), inputPath.slice(2));
  return inputPath;
}

function assertOutsideRepo(resolvedKeyPath: string): void {
  const rel = path.relative(repoRoot, resolvedKeyPath);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to load Ed25519 private key inside repository (${resolvedKeyPath}). Keep private keys outside git (e.g. ~/.config/bot-hub/keys/).`,
    );
  }
}

function loadPrivateKeyPkcs8Base64Url(keyFilePath: string): {
  privateKeyPkcs8: string;
  publicKey: string;
} {
  const resolved = path.resolve(expandHome(keyFilePath));
  assertOutsideRepo(resolved);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Private key file not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, 'utf8').trim();
  let pkcs8Base64Url = raw;
  if (raw.startsWith('{')) {
    const parsed = JSON.parse(raw) as { privateKeyPkcs8?: string };
    if (!parsed.privateKeyPkcs8) {
      throw new Error(`JSON key file missing "privateKeyPkcs8": ${resolved}`);
    }
    pkcs8Base64Url = parsed.privateKeyPkcs8.trim();
  }
  const keyObj = createPrivateKey({
    key: Buffer.from(pkcs8Base64Url, 'base64url'),
    format: 'der',
    type: 'pkcs8',
  });
  const pubSpki = createPublicKey(keyObj).export({ format: 'der', type: 'spki' });
  const rawPub = new Uint8Array(pubSpki.subarray(pubSpki.length - 32));
  return {
    privateKeyPkcs8: pkcs8Base64Url,
    publicKey: bytesToBase64Url(rawPub),
  };
}

async function main(): Promise<void> {
  const defaultKeyPath = path.join(os.homedir(), '.config/bot-hub/keys/iwalk-dev.pkcs8');
  const keyPath = getArg('--key') ?? process.env.BOT_NODE_PRIVATE_KEY_PATH ?? defaultKeyPath;
  const { privateKeyPkcs8, publicKey } = loadPrivateKeyPkcs8Base64Url(keyPath);

  const existing = fs.existsSync(workflowManifestSignaturePath)
    ? (JSON.parse(fs.readFileSync(workflowManifestSignaturePath, 'utf8')) as Partial<WorkflowManifestSignatureFile>)
    : undefined;

  const keyId = getArg('--key-id') ?? existing?.identity?.keyId ?? 'iwalk-2026-main';
  const updatedAt = getArg('--updated-at') ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  let endorsements: NodeEndorsement[] | undefined = existing?.endorsements;
  const endorseOrigin = getArg('--endorse-origin');
  const endorsePubkey = getArg('--endorse-pubkey');
  const endorseReason = getArg('--endorse-reason');
  const endorseSince = getArg('--endorse-since');
  if (endorseOrigin && endorsePubkey && endorseReason && endorseSince) {
    const rest = (endorsements ?? []).filter((e) => e.origin !== endorseOrigin);
    endorsements = [
      ...rest,
      {
        origin: endorseOrigin,
        publicKey: endorsePubkey,
        reason: endorseReason,
        since: endorseSince,
      },
    ];
  }

  const packs = await loadWorkflowPacks();
  const identity: WorkflowManifestSignatureFile['identity'] = {
    keyId,
    algorithm: 'Ed25519',
    publicKey,
    ...(existing?.identity?.previousKeyRotation
      ? { previousKeyRotation: existing.identity.previousKeyRotation }
      : {}),
  };

  const unsigned = buildUnsignedNodeManifest({
    packs,
    identity,
    endorsements,
    updatedAt,
  });
  const canonicalJson = canonicalizeJsonRfc8785(unsigned);
  const sigValue = await signEd25519CanonicalBytes(canonicalJson, privateKeyPkcs8);

  const manifest: BotNodeManifest = {
    ...unsigned,
    signature: {
      keyId,
      algorithm: 'Ed25519',
      canonicalization: 'rfc8785',
      value: sigValue,
    },
  };

  const verified = await validateBotNodeManifest(manifest, {
    expectedOrigin: SITE_ORIGIN,
    anchoredPublicKey: publicKey,
  });
  if (!verified.ok) {
    const detail = verified.issues.map((i) => `[${i.code}] ${i.message}`).join('; ');
    throw new Error(`Self-verification failed after signing: ${detail}`);
  }

  const workflowsMap: WorkflowManifestSignatureFile['workflows'] = {};
  for (const pack of packs) {
    workflowsMap[pack.entry.id] = {
      version: pack.entry.version,
      canonicalSha256: pack.canonicalSha256,
      updatedAt: pack.entry.updatedAt,
    };
  }

  const sigFile: WorkflowManifestSignatureFile = {
    specVersion: '0.1',
    origin: SITE_ORIGIN,
    identity,
    ...(endorsements && endorsements.length > 0 ? { endorsements } : {}),
    updatedAt,
    workflows: workflowsMap,
    signature: manifest.signature,
  };

  fs.writeFileSync(
    workflowManifestSignaturePath,
    `${JSON.stringify(sigFile, null, 2)}\n`,
    'utf8',
  );

  const fingerprint = await computePublicKeyFingerprint(publicKey);
  console.log(`Signed ${packs.length} workflows -> ${path.relative(repoRoot, workflowManifestSignaturePath)}`);
  console.log(`  origin:      ${SITE_ORIGIN}`);
  console.log(`  keyId:       ${keyId}`);
  console.log(`  publicKey:   ${publicKey}`);
  console.log(`  fingerprint: ${fingerprint}`);
  for (const pack of packs) {
    console.log(`  - ${pack.entry.id}@${pack.entry.version}: ${pack.canonicalSha256}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
