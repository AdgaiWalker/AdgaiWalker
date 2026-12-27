/**
 * workflows — 0 号主权节点 Bot Workflow Pack v0.1 加载、清单构造与只读验签（SSOT）。
 * 依赖：gray-matter、@walker/shared、paths、site
 * 被调用：sign-workflows / emit-static-feeds / verify-geo
 */
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  canonicalizeWorkflowMarkdown,
  validateBotNodeManifest,
  validateWorkflowPackParts,
  type BotNodeManifest,
  type BotNodeManifestUnsigned,
  type NodeEndorsement,
  type NodeKeyRotation,
  type NodeWorkflowEntry,
  type WorkflowPackFrontmatter,
} from '@walker/shared/workflow';
import { contentWorkflowsDir, workflowManifestSignaturePath } from './paths';
import { absoluteUrl, AUTHOR, SITE_ORIGIN } from './site';

export interface LoadedWorkflowPack {
  filePath: string;
  frontmatter: WorkflowPackFrontmatter;
  body: string;
  canonical: string;
  canonicalSha256: string;
  entry: NodeWorkflowEntry;
}

export interface WorkflowManifestSignatureFile {
  specVersion: '0.1';
  origin: string;
  identity: {
    keyId: string;
    algorithm: 'Ed25519';
    publicKey: string;
    previousKeyRotation?: NodeKeyRotation;
  };
  endorsements?: NodeEndorsement[];
  updatedAt: string;
  workflows: Record<
    string,
    {
      version: string;
      canonicalSha256: string;
      updatedAt: string;
    }
  >;
  signature: {
    keyId: string;
    algorithm: 'Ed25519';
    canonicalization: 'rfc8785';
    value: string;
  };
}

export function workflowRawPath(id: string): string {
  return `/workflows/${encodeURIComponent(id)}/index.md`;
}

export async function loadWorkflowPacks(
  workflowsDir = contentWorkflowsDir,
): Promise<LoadedWorkflowPack[]> {
  if (!fs.existsSync(workflowsDir)) {
    throw new Error(`Missing workflows directory: ${workflowsDir}`);
  }
  const files = fs
    .readdirSync(workflowsDir)
    .filter((name) => name.endsWith('.md'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (files.length === 0) {
    throw new Error(`No workflow .md files found in ${workflowsDir}`);
  }

  const packs: LoadedWorkflowPack[] = [];
  const seenIds = new Set<string>();

  for (const fileName of files) {
    const filePath = path.join(workflowsDir, fileName);
    const rawBytes = new Uint8Array(fs.readFileSync(filePath));
    const canonicalSource = canonicalizeWorkflowMarkdown(rawBytes);
    const parsed = matter(canonicalSource);
    const result = await validateWorkflowPackParts({
      rawInput: rawBytes,
      frontmatter: (parsed.data ?? {}) as Record<string, unknown>,
      body: parsed.content,
    });
    if (!result.ok) {
      const detail = result.issues.map((i) => `[${i.code}] ${i.message}`).join('; ');
      throw new Error(`Workflow pack validation failed for ${fileName}: ${detail}`);
    }

    const expectedSlug = fileName.replace(/\.md$/i, '');
    if (result.frontmatter.id !== expectedSlug) {
      throw new Error(
        `Workflow filename "${fileName}" does not match frontmatter id "${result.frontmatter.id}"`,
      );
    }
    if (seenIds.has(result.frontmatter.id)) {
      throw new Error(`Duplicate workflow id: ${result.frontmatter.id}`);
    }
    seenIds.add(result.frontmatter.id);

    if (!result.frontmatter.updatedAt) {
      throw new Error(
        `Workflow "${result.frontmatter.id}" must specify frontmatter updatedAt (ISO-8601 with timezone) for deterministic builds`,
      );
    }

    const rawUrl = absoluteUrl(workflowRawPath(result.frontmatter.id));
    packs.push({
      filePath,
      frontmatter: result.frontmatter,
      body: parsed.content,
      canonical: result.canonical,
      canonicalSha256: result.canonicalSha256,
      entry: {
        id: result.frontmatter.id,
        version: result.frontmatter.version,
        title: result.frontmatter.title,
        pageUrl: rawUrl,
        rawUrl,
        canonicalSha256: result.canonicalSha256,
        updatedAt: result.frontmatter.updatedAt,
      },
    });
  }

  packs.sort((a, b) => (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
  return packs;
}

export function buildUnsignedNodeManifest(options: {
  packs: readonly LoadedWorkflowPack[];
  identity: WorkflowManifestSignatureFile['identity'];
  endorsements?: NodeEndorsement[];
  updatedAt: string;
}): BotNodeManifestUnsigned {
  return {
    specVersion: '0.1',
    origin: SITE_ORIGIN,
    author: {
      name: AUTHOR.name,
      homepage: AUTHOR.url,
    },
    identity: options.identity,
    workflows: options.packs.map((pack) => pack.entry),
    ...(options.endorsements && options.endorsements.length > 0
      ? { endorsements: options.endorsements }
      : {}),
    updatedAt: options.updatedAt,
  };
}

export function readWorkflowSignatureFile(
  sigPath = workflowManifestSignaturePath,
): WorkflowManifestSignatureFile {
  if (!fs.existsSync(sigPath)) {
    throw new Error(
      `Missing workflow manifest signature file: ${sigPath}. Run "pnpm workflows:sign" offline first.`,
    );
  }
  return JSON.parse(fs.readFileSync(sigPath, 'utf8')) as WorkflowManifestSignatureFile;
}

/**
 * 构建期只读验签：使用仓库内公钥与签名文件对实时 content/workflows/*.md 派生的清单做验签。
 * 任何未签名修改、哈希漂移或签名无效均 Fail-Closed 阻断构建。
 */
export async function buildAndVerifySignedNodeManifest(options?: {
  workflowsDir?: string;
  signaturePath?: string;
}): Promise<{ packs: LoadedWorkflowPack[]; manifest: BotNodeManifest }> {
  const packs = await loadWorkflowPacks(options?.workflowsDir);
  const sigFile = readWorkflowSignatureFile(options?.signaturePath);

  if (sigFile.origin !== SITE_ORIGIN) {
    throw new Error(
      `manifest-signature.json origin "${sigFile.origin}" does not match SITE_ORIGIN "${SITE_ORIGIN}"`,
    );
  }

  const liveIds = packs.map((p) => p.entry.id);
  const signedIds = Object.keys(sigFile.workflows ?? {}).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (JSON.stringify(liveIds) !== JSON.stringify(signedIds)) {
    throw new Error(
      `Workflow set mismatch between content/workflows (${liveIds.join(', ')}) and manifest-signature.json (${signedIds.join(', ')}). Re-run "pnpm workflows:sign".`,
    );
  }

  for (const pack of packs) {
    const expected = sigFile.workflows[pack.entry.id];
    if (!expected) {
      throw new Error(`Missing signed hash entry for workflow "${pack.entry.id}"`);
    }
    if (expected.canonicalSha256 !== pack.canonicalSha256) {
      throw new Error(
        `Hash mismatch for workflow "${pack.entry.id}": live=${pack.canonicalSha256}, signed=${expected.canonicalSha256}. Re-run "pnpm workflows:sign".`,
      );
    }
    if (expected.version !== pack.entry.version || expected.updatedAt !== pack.entry.updatedAt) {
      throw new Error(
        `Metadata drift for workflow "${pack.entry.id}". Re-run "pnpm workflows:sign".`,
      );
    }
  }

  const unsigned = buildUnsignedNodeManifest({
    packs,
    identity: sigFile.identity,
    endorsements: sigFile.endorsements,
    updatedAt: sigFile.updatedAt,
  });
  const manifest: BotNodeManifest = {
    ...unsigned,
    signature: sigFile.signature,
  };

  const verified = await validateBotNodeManifest(manifest, {
    expectedOrigin: SITE_ORIGIN,
    anchoredPublicKey: sigFile.identity.publicKey,
  });
  if (!verified.ok) {
    const detail = verified.issues.map((i) => `[${i.code}] ${i.message}`).join('; ');
    throw new Error(`Ed25519 manifest signature verification failed: ${detail}`);
  }

  return { packs, manifest: verified.manifest };
}
