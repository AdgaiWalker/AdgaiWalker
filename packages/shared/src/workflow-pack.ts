/**
 * Bot Workflow Pack v0.1 零 IO 纯函数实现（供静态构建、门禁校验与跨节点验签共用）。
 * 严禁引入任何 Node I/O 或 UI 框架依赖，使用标准 WebCrypto 保持浏览器/Node 一致。
 */
import { isOneOf, isRecord } from './guards.js';
import {
  canonicalizeWorkflowMarkdown,
  isSafeRelativeWorkspacePath,
  scanWorkflowMarkdownBody,
  scanWorkflowRawSecurity,
  type WorkflowPackErrorCode,
  type WorkflowPackIssue,
} from './workflow-pack-scanner.js';

export * from './workflow-pack-scanner.js';

const textEncoder = new TextEncoder();

export const WORKFLOW_PACK_SPEC_VERSION = '0.1' as const;

const BASE64URL_PUBKEY_RE = /^[A-Za-z0-9_-]{43,44}$/;
const SHA256_RE = /^sha256:[a-f0-9]{64}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+$/;
const KEY_ID_RE = /^[a-z0-9-]{4,32}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_OFFSET_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const WORKFLOW_SCENARIOS = ['noise-filter', 'decision-audit', 'local-distill', 'periodic-watch'] as const;
const MODEL_TIERS = ['local-small', 'flash', 'frontier'] as const;
const FS_MODES = ['read-only', 'workspace-write'] as const;
const NETWORK_MODES = ['none', 'allowlist'] as const;

const isWorkflowScenario = isOneOf(WORKFLOW_SCENARIOS);
const isModelTier = isOneOf(MODEL_TIERS);
const isFsMode = isOneOf(FS_MODES);
const isNetworkMode = isOneOf(NETWORK_MODES);

const ALLOWED_CAPABILITY_KEYS = new Set(['fsMode', 'readGlobs', 'writeDir', 'network', 'allowedDomains', 'shell']);
const ALLOWED_IO_CONTRACT_KEYS = new Set(['immutableInputs', 'onMissingInput', 'inputs', 'outputs']);
const ALLOWED_IO_INPUT_KEYS = new Set(['name', 'path', 'format', 'required', 'minFiles', 'description']);
const ALLOWED_IO_OUTPUT_KEYS = new Set(['name', 'path', 'format', 'schemaHint', 'pipeCompatibleWith']);
const ALLOWED_MANIFEST_TOP_KEYS = new Set(['specVersion', 'origin', 'author', 'identity', 'workflows', 'endorsements', 'updatedAt', 'signature']);
const ALLOWED_AUTHOR_KEYS = new Set(['name', 'homepage', 'contact']);
const ALLOWED_IDENTITY_KEYS = new Set(['keyId', 'algorithm', 'publicKey', 'previousKeyRotation']);
const ALLOWED_ROTATION_KEYS = new Set(['previousPublicKey', 'rotatedAt', 'signedByPreviousKey']);
const ALLOWED_WORKFLOW_ENTRY_KEYS = new Set(['id', 'version', 'title', 'pageUrl', 'rawUrl', 'canonicalSha256', 'updatedAt']);
const ALLOWED_ENDORSEMENT_KEYS = new Set(['origin', 'publicKey', 'reason', 'since']);
const ALLOWED_SIGNATURE_KEYS = new Set(['keyId', 'algorithm', 'canonicalization', 'value']);

export interface WorkflowCapabilities {
  fsMode: (typeof FS_MODES)[number];
  readGlobs: string[];
  writeDir?: string;
  network: (typeof NETWORK_MODES)[number];
  allowedDomains: string[];
  shell: boolean;
}

export interface WorkflowIoInput {
  name: string;
  path: string;
  format: string;
  required: boolean;
  minFiles?: number;
  description: string;
}

export interface WorkflowIoOutput {
  name: string;
  path: string;
  format: string;
  schemaHint: string;
  pipeCompatibleWith?: string[];
}

export interface WorkflowIoContract {
  immutableInputs: true;
  onMissingInput: 'halt_and_report';
  inputs: WorkflowIoInput[];
  outputs: WorkflowIoOutput[];
}

export interface WorkflowPackFrontmatter {
  packSpec: '0.1';
  id: string;
  version: string;
  title: string;
  scenario: (typeof WORKFLOW_SCENARIOS)[number];
  summary: string;
  minModelTier: (typeof MODEL_TIERS)[number];
  cleanSessionRequired: true;
  capabilities: WorkflowCapabilities;
  ioContract: WorkflowIoContract;
  updatedAt?: string;
}

export interface NodeKeyRotation {
  previousPublicKey: string;
  rotatedAt: string;
  signedByPreviousKey: string;
}

export interface NodeWorkflowEntry {
  id: string;
  version: string;
  title: string;
  pageUrl: string;
  rawUrl: string;
  canonicalSha256: string;
  updatedAt: string;
}

export interface NodeEndorsement {
  origin: string;
  publicKey: string;
  reason: string;
  since: string;
}

export interface BotNodeManifestUnsigned {
  specVersion: '0.1';
  origin: string;
  author: { name: string; homepage: string; contact?: string };
  identity: { keyId: string; algorithm: 'Ed25519'; publicKey: string; previousKeyRotation?: NodeKeyRotation };
  workflows: NodeWorkflowEntry[];
  endorsements?: NodeEndorsement[];
  updatedAt: string;
}

export interface BotNodeManifest extends BotNodeManifestUnsigned {
  signature: { keyId: string; algorithm: 'Ed25519'; canonicalization: 'rfc8785'; value: string };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toCopyBuffer(input: Uint8Array | string): Uint8Array<ArrayBuffer> {
  const raw = typeof input === 'string' ? textEncoder.encode(input) : input;
  const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
  copy.set(raw);
  return copy;
}

export async function sha256Prefixed(input: Uint8Array | string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toCopyBuffer(input));
  return `sha256:${bytesToHex(new Uint8Array(digest))}`;
}

export async function hashWorkflowMarkdown(
  input: Uint8Array | string,
): Promise<{ canonical: string; canonicalSha256: string }> {
  const canonical = canonicalizeWorkflowMarkdown(input);
  const canonicalSha256 = await sha256Prefixed(canonical);
  return { canonical, canonicalSha256 };
}

export async function computePublicKeyFingerprint(publicKeyBase64Url: string): Promise<string> {
  return sha256Prefixed(base64UrlToBytes(publicKeyBase64Url));
}

/** RFC 8785 (JCS) 确定性 JSON 序列化（按 UTF-16 代码单元排序键名） */
export function canonicalizeJsonRfc8785(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('RFC 8785 forbids non-finite numbers');
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJsonRfc8785(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJsonRfc8785(record[key])}`).join(',')}}`;
  }
  throw new TypeError(`Unsupported JSON value type: ${typeof value}`);
}

export async function signEd25519CanonicalBytes(payload: Uint8Array | string, privateKeyPkcs8Base64Url: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey('pkcs8', toCopyBuffer(base64UrlToBytes(privateKeyPkcs8Base64Url)), { name: 'Ed25519' }, false, ['sign']);
  const sig = await globalThis.crypto.subtle.sign('Ed25519', key, toCopyBuffer(payload));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function verifyEd25519CanonicalBytes(
  payload: Uint8Array | string,
  signatureBase64Url: string,
  publicKeyRawBase64Url: string,
): Promise<boolean> {
  try {
    const pubBytes = base64UrlToBytes(publicKeyRawBase64Url);
    const sigBytes = base64UrlToBytes(signatureBase64Url);
    if (pubBytes.byteLength !== 32 || sigBytes.byteLength !== 64) return false;
    const key = await globalThis.crypto.subtle.importKey('raw', toCopyBuffer(pubBytes), { name: 'Ed25519' }, false, ['verify']);
    return await globalThis.crypto.subtle.verify('Ed25519', key, toCopyBuffer(sigBytes), toCopyBuffer(payload));
  } catch {
    return false;
  }
}

export function buildKeyRotationPayload(origin: string, previousPublicKey: string, newPublicKey: string, rotatedAt: string): string {
  return canonicalizeJsonRfc8785({ type: 'bot-node-key-rotation-v0.1', origin, previousPublicKey, newPublicKey, rotatedAt });
}

function unknownKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): string[] {
  return Object.keys(record).filter((key) => !allowed.has(key));
}

function isBoundedStr(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

function isStrMatch(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value);
}

function pushIssue(issues: WorkflowPackIssue[], code: WorkflowPackErrorCode, message: string): void {
  issues.push({ code, message });
}

function parseNonEmptyStringArray(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0)
    ? (value as string[])
    : null;
}

function validateCapabilities(capRaw: unknown, issues: WorkflowPackIssue[]): WorkflowCapabilities | null {
  if (!isRecord(capRaw)) {
    pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities must be an object');
    return null;
  }
  for (const extra of unknownKeys(capRaw, ALLOWED_CAPABILITY_KEYS)) {
    pushIssue(issues, 'UNKNOWN_CAPABILITY_FAIL_CLOSED', `Unknown capability key forbidden: ${extra}`);
  }
  const readGlobs = parseNonEmptyStringArray(capRaw.readGlobs);
  const allowedDomains = capRaw.allowedDomains === undefined ? [] : parseNonEmptyStringArray(capRaw.allowedDomains);
  const shell = capRaw.shell === undefined ? false : typeof capRaw.shell === 'boolean' ? capRaw.shell : null;
  if (!isFsMode(capRaw.fsMode)) pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities.fsMode invalid');
  if (!readGlobs || readGlobs.length > 20) pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities.readGlobs invalid');
  if (!isNetworkMode(capRaw.network)) pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities.network invalid');
  if (!allowedDomains || allowedDomains.length > 20) pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities.allowedDomains invalid');
  if (shell === null) pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities.shell must be boolean');
  if (capRaw.writeDir !== undefined && typeof capRaw.writeDir !== 'string') {
    pushIssue(issues, 'INVALID_FRONTMATTER', 'capabilities.writeDir must be string');
  }
  for (const glob of readGlobs ?? []) {
    if (!isSafeRelativeWorkspacePath(glob)) pushIssue(issues, 'UNSAFE_PATH_SCOPE', `Unsafe readGlob outside workspace: ${glob}`);
  }
  if (capRaw.fsMode === 'read-only' && capRaw.writeDir !== undefined) {
    pushIssue(issues, 'UNSAFE_PATH_SCOPE', 'writeDir must not be set when fsMode is read-only');
  } else if (capRaw.fsMode === 'workspace-write' && (typeof capRaw.writeDir !== 'string' || !isSafeRelativeWorkspacePath(capRaw.writeDir))) {
    pushIssue(issues, 'UNSAFE_PATH_SCOPE', `Unsafe or missing writeDir: ${String(capRaw.writeDir)}`);
  }
  if (!isFsMode(capRaw.fsMode) || !readGlobs || !isNetworkMode(capRaw.network) || !allowedDomains || shell === null) {
    return null;
  }
  return {
    fsMode: capRaw.fsMode,
    readGlobs,
    ...(typeof capRaw.writeDir === 'string' ? { writeDir: capRaw.writeDir } : {}),
    network: capRaw.network,
    allowedDomains,
    shell,
  };
}

function validateIoContract(ioRaw: unknown, issues: WorkflowPackIssue[]): WorkflowIoContract | null {
  if (!isRecord(ioRaw)) {
    pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract must be an object');
    return null;
  }
  for (const extra of unknownKeys(ioRaw, ALLOWED_IO_CONTRACT_KEYS)) {
    pushIssue(issues, 'INVALID_FRONTMATTER', `Unexpected ioContract key: ${extra}`);
  }
  if (ioRaw.immutableInputs !== true) pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract.immutableInputs must be true');
  if (ioRaw.onMissingInput !== 'halt_and_report') pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract.onMissingInput must be "halt_and_report"');

  const inputs: WorkflowIoInput[] = [];
  if (!Array.isArray(ioRaw.inputs) || ioRaw.inputs.length < 1 || ioRaw.inputs.length > 20) {
    pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract.inputs must have 1..20 items');
  } else {
    for (const entry of ioRaw.inputs) {
      if (!isRecord(entry) || unknownKeys(entry, ALLOWED_IO_INPUT_KEYS).length > 0) {
        pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract.inputs entry invalid');
        continue;
      }
      const minFilesOk = entry.minFiles === undefined || (Number.isInteger(entry.minFiles) && (entry.minFiles as number) >= 1);
      if (
        !isBoundedStr(entry.name, 1, 64) || typeof entry.path !== 'string' ||
        !isBoundedStr(entry.format, 1, 32) || typeof entry.required !== 'boolean' ||
        !isBoundedStr(entry.description, 1, 200) || !minFilesOk
      ) {
        pushIssue(issues, 'INVALID_FRONTMATTER', `ioContract input "${String(entry.name)}" has invalid fields`);
        continue;
      }
      if (!isSafeRelativeWorkspacePath(entry.path)) pushIssue(issues, 'UNSAFE_PATH_SCOPE', `Unsafe ioContract input path: ${entry.path}`);
      inputs.push({
        name: entry.name,
        path: entry.path,
        format: entry.format,
        required: entry.required,
        ...(typeof entry.minFiles === 'number' ? { minFiles: entry.minFiles } : {}),
        description: entry.description,
      });
    }
  }

  const outputs: WorkflowIoOutput[] = [];
  if (!Array.isArray(ioRaw.outputs) || ioRaw.outputs.length < 1 || ioRaw.outputs.length > 10) {
    pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract.outputs must have 1..10 items');
  } else {
    for (const entry of ioRaw.outputs) {
      if (!isRecord(entry) || unknownKeys(entry, ALLOWED_IO_OUTPUT_KEYS).length > 0) {
        pushIssue(issues, 'INVALID_FRONTMATTER', 'ioContract.outputs entry invalid');
        continue;
      }
      const pipeOk =
        entry.pipeCompatibleWith === undefined ||
        (Array.isArray(entry.pipeCompatibleWith) && entry.pipeCompatibleWith.every((s) => isStrMatch(s, SLUG_RE)));
      if (
        !isBoundedStr(entry.name, 1, 64) || typeof entry.path !== 'string' ||
        !isBoundedStr(entry.format, 1, 32) || !isBoundedStr(entry.schemaHint, 1, 300) || !pipeOk
      ) {
        pushIssue(issues, 'INVALID_FRONTMATTER', `ioContract output "${String(entry.name)}" has invalid fields`);
        continue;
      }
      if (!isSafeRelativeWorkspacePath(entry.path)) pushIssue(issues, 'UNSAFE_PATH_SCOPE', `Unsafe ioContract output path: ${entry.path}`);
      outputs.push({
        name: entry.name,
        path: entry.path,
        format: entry.format,
        schemaHint: entry.schemaHint,
        ...(Array.isArray(entry.pipeCompatibleWith) ? { pipeCompatibleWith: entry.pipeCompatibleWith as string[] } : {}),
      });
    }
  }

  if (ioRaw.immutableInputs !== true || ioRaw.onMissingInput !== 'halt_and_report' || inputs.length === 0 || outputs.length === 0) {
    return null;
  }
  return { immutableInputs: true, onMissingInput: 'halt_and_report', inputs, outputs };
}

export function validateWorkflowFrontmatter(
  data: Record<string, unknown>,
): { ok: true; frontmatter: WorkflowPackFrontmatter } | { ok: false; issues: WorkflowPackIssue[] } {
  const issues: WorkflowPackIssue[] = [];
  if (data.packSpec !== WORKFLOW_PACK_SPEC_VERSION) pushIssue(issues, 'INVALID_FRONTMATTER', 'packSpec must be "0.1"');
  if (!isStrMatch(data.id, SLUG_RE)) pushIssue(issues, 'INVALID_FRONTMATTER', 'id must be a valid lowercase kebab-case slug');
  if (!isStrMatch(data.version, SEMVER_RE)) pushIssue(issues, 'INVALID_FRONTMATTER', 'version must be semver (x.y.z)');
  if (!isBoundedStr(data.title, 2, 120)) pushIssue(issues, 'INVALID_FRONTMATTER', 'title must be 2..120 chars');
  if (!isWorkflowScenario(data.scenario)) pushIssue(issues, 'INVALID_FRONTMATTER', 'scenario must be a valid workflow scenario');
  if (!isBoundedStr(data.summary, 8, 300)) pushIssue(issues, 'INVALID_FRONTMATTER', 'summary must be 8..300 chars');
  if (!isModelTier(data.minModelTier)) pushIssue(issues, 'INVALID_FRONTMATTER', 'minModelTier must be local-small | flash | frontier');
  if (data.cleanSessionRequired !== true) pushIssue(issues, 'INVALID_FRONTMATTER', 'cleanSessionRequired must be true');
  if (data.updatedAt !== undefined && !isStrMatch(data.updatedAt, ISO_DATETIME_OFFSET_RE)) {
    pushIssue(issues, 'INVALID_FRONTMATTER', 'updatedAt must be ISO-8601 datetime with timezone');
  }

  const capabilities = validateCapabilities(data.capabilities, issues);
  const ioContract = validateIoContract(data.ioContract, issues);
  if (issues.length > 0 || !capabilities || !ioContract) return { ok: false, issues };

  return {
    ok: true,
    frontmatter: {
      packSpec: '0.1',
      id: data.id as string,
      version: data.version as string,
      title: data.title as string,
      scenario: data.scenario as WorkflowPackFrontmatter['scenario'],
      summary: data.summary as string,
      minModelTier: data.minModelTier as WorkflowPackFrontmatter['minModelTier'],
      cleanSessionRequired: true,
      capabilities,
      ioContract,
      ...(typeof data.updatedAt === 'string' ? { updatedAt: data.updatedAt } : {}),
    },
  };
}

export type VerifyWorkflowPackPartsResult =
  | { ok: true; frontmatter: WorkflowPackFrontmatter; canonical: string; canonicalSha256: string }
  | { ok: false; issues: WorkflowPackIssue[] };

export async function validateWorkflowPackParts(input: {
  rawInput: Uint8Array | string;
  frontmatter: Record<string, unknown>;
  body: string;
}): Promise<VerifyWorkflowPackPartsResult> {
  let canonical: string;
  let canonicalSha256: string;
  try {
    ({ canonical, canonicalSha256 } = await hashWorkflowMarkdown(input.rawInput));
  } catch (error) {
    return {
      ok: false,
      issues: [{ code: 'INVALID_UTF8', message: error instanceof Error ? error.message : 'Invalid UTF-8' }],
    };
  }
  const rawIssues = scanWorkflowRawSecurity(canonical);
  if (rawIssues.length > 0) return { ok: false, issues: rawIssues };
  const fmResult = validateWorkflowFrontmatter(input.frontmatter);
  if (!fmResult.ok) return fmResult;
  const bodyIssues = scanWorkflowMarkdownBody(input.body);
  if (bodyIssues.length > 0) return { ok: false, issues: bodyIssues };
  return { ok: true, frontmatter: fmResult.frontmatter, canonical, canonicalSha256 };
}

function parseHttpsUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || !raw.startsWith('https://')) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export type VerifyBotNodeManifestResult =
  | { ok: true; manifest: BotNodeManifest; canonicalManifestJson: string }
  | { ok: false; issues: WorkflowPackIssue[] };

function validateManifestSchema(rawManifest: Record<string, unknown>, issues: WorkflowPackIssue[]): void {
  for (const extra of unknownKeys(rawManifest, ALLOWED_MANIFEST_TOP_KEYS)) {
    pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', `Unexpected manifest key: ${extra}`);
  }
  if (rawManifest.specVersion !== '0.1') pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'specVersion must be "0.1"');
  if (!isStrMatch(rawManifest.origin, ORIGIN_RE)) pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'origin must match https://<host>');
  if (!isStrMatch(rawManifest.updatedAt, ISO_DATETIME_OFFSET_RE)) {
    pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'updatedAt must be ISO-8601 datetime with timezone');
  }

  const author = rawManifest.author;
  if (
    !isRecord(author) || unknownKeys(author, ALLOWED_AUTHOR_KEYS).length > 0 ||
    !isBoundedStr(author.name, 1, 64) || !parseHttpsUrl(author.homepage) ||
    (author.contact !== undefined && (typeof author.contact !== 'string' || author.contact.length > 128))
  ) {
    pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'author invalid');
  }

  const identity = rawManifest.identity;
  if (
    !isRecord(identity) || unknownKeys(identity, ALLOWED_IDENTITY_KEYS).length > 0 ||
    !isStrMatch(identity.keyId, KEY_ID_RE) || identity.algorithm !== 'Ed25519' ||
    !isStrMatch(identity.publicKey, BASE64URL_PUBKEY_RE)
  ) {
    pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'identity invalid');
  } else if (identity.previousKeyRotation !== undefined) {
    const rot = identity.previousKeyRotation;
    if (
      !isRecord(rot) || unknownKeys(rot, ALLOWED_ROTATION_KEYS).length > 0 ||
      !isStrMatch(rot.previousPublicKey, BASE64URL_PUBKEY_RE) ||
      !isStrMatch(rot.rotatedAt, ISO_DATETIME_OFFSET_RE) ||
      typeof rot.signedByPreviousKey !== 'string' || rot.signedByPreviousKey.length < 64
    ) {
      pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'identity.previousKeyRotation invalid');
    }
  }

  const workflows = rawManifest.workflows;
  if (!Array.isArray(workflows) || workflows.length < 1 || workflows.length > 100) {
    pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'workflows must have 1..100 items');
  } else {
    for (const wf of workflows) {
      if (!isRecord(wf) || unknownKeys(wf, ALLOWED_WORKFLOW_ENTRY_KEYS).length > 0) {
        pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'workflow entry has unexpected shape');
        continue;
      }
      if (
        !isStrMatch(wf.id, SLUG_RE) || !isStrMatch(wf.version, SEMVER_RE) ||
        !isBoundedStr(wf.title, 2, 120) || !parseHttpsUrl(wf.pageUrl) ||
        !parseHttpsUrl(wf.rawUrl)?.pathname.endsWith('.md') ||
        !isStrMatch(wf.canonicalSha256, SHA256_RE) || !isStrMatch(wf.updatedAt, ISO_DATETIME_OFFSET_RE)
      ) {
        pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', `workflow entry "${String(wf.id)}" invalid`);
      }
    }
  }

  if (rawManifest.endorsements !== undefined) {
    if (!Array.isArray(rawManifest.endorsements) || rawManifest.endorsements.length > 50) {
      pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'endorsements must be array <= 50');
    } else {
      for (const end of rawManifest.endorsements) {
        if (
          !isRecord(end) || unknownKeys(end, ALLOWED_ENDORSEMENT_KEYS).length > 0 ||
          !isStrMatch(end.origin, ORIGIN_RE) || !isStrMatch(end.publicKey, BASE64URL_PUBKEY_RE) ||
          !isBoundedStr(end.reason, 4, 200) || !isStrMatch(end.since, ISO_DATE_RE)
        ) {
          pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'endorsement entry invalid');
        }
      }
    }
  }

  const sig = rawManifest.signature;
  if (
    !isRecord(sig) || unknownKeys(sig, ALLOWED_SIGNATURE_KEYS).length > 0 ||
    !isBoundedStr(sig.keyId, 1, 64) || sig.algorithm !== 'Ed25519' ||
    sig.canonicalization !== 'rfc8785' || typeof sig.value !== 'string' || sig.value.length < 64
  ) {
    pushIssue(issues, 'INVALID_MANIFEST_SCHEMA', 'signature invalid');
  }
}

export async function validateBotNodeManifest(
  rawManifest: unknown,
  options?: { expectedOrigin?: string; anchoredPublicKey?: string },
): Promise<VerifyBotNodeManifestResult> {
  if (!isRecord(rawManifest)) {
    return { ok: false, issues: [{ code: 'INVALID_MANIFEST_SCHEMA', message: 'Manifest must be an object' }] };
  }
  const issues: WorkflowPackIssue[] = [];
  validateManifestSchema(rawManifest, issues);
  if (issues.length > 0) return { ok: false, issues };

  const manifest = rawManifest as unknown as BotNodeManifest;
  if (options?.expectedOrigin && manifest.origin !== options.expectedOrigin) {
    pushIssue(issues, 'CROSS_ORIGIN_WORKFLOW', `Manifest origin ${manifest.origin} does not match expected ${options.expectedOrigin}`);
  }
  for (const wf of manifest.workflows) {
    if (new URL(wf.pageUrl).origin !== manifest.origin) {
      pushIssue(issues, 'CROSS_ORIGIN_WORKFLOW', `Workflow ${wf.id} pageUrl origin mismatch`);
    }
    if (new URL(wf.rawUrl).origin !== manifest.origin) {
      pushIssue(issues, 'CROSS_ORIGIN_WORKFLOW', `Workflow ${wf.id} rawUrl origin mismatch`);
    }
  }
  if (manifest.signature.keyId !== manifest.identity.keyId) {
    pushIssue(issues, 'INVALID_SIGNATURE', 'signature.keyId does not match identity.keyId');
  }
  if (issues.length > 0) return { ok: false, issues };

  const { signature, ...unsignedManifest } = manifest;
  const canonicalManifestJson = canonicalizeJsonRfc8785(unsignedManifest);
  const sigOk = await verifyEd25519CanonicalBytes(canonicalManifestJson, signature.value, manifest.identity.publicKey);
  if (!sigOk) {
    return { ok: false, issues: [{ code: 'INVALID_SIGNATURE', message: 'Ed25519 manifest signature invalid' }] };
  }

  if (options?.anchoredPublicKey && options.anchoredPublicKey !== manifest.identity.publicKey) {
    const rotation = manifest.identity.previousKeyRotation;
    if (!rotation || rotation.previousPublicKey !== options.anchoredPublicKey) {
      return { ok: false, issues: [{ code: 'UNVERIFIED_KEY_CHANGE', message: 'Public key changed without valid previousKeyRotation' }] };
    }
    const rotationPayload = buildKeyRotationPayload(
      manifest.origin,
      rotation.previousPublicKey,
      manifest.identity.publicKey,
      rotation.rotatedAt,
    );
    const rotationOk = await verifyEd25519CanonicalBytes(rotationPayload, rotation.signedByPreviousKey, options.anchoredPublicKey);
    if (!rotationOk) {
      return { ok: false, issues: [{ code: 'UNVERIFIED_KEY_CHANGE', message: 'previousKeyRotation signature verification failed' }] };
    }
  }

  return { ok: true, manifest, canonicalManifestJson };
}
