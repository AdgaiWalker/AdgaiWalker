/**
 * Bot Workflow Pack v0.1 零 IO 纯函数实现（供静态构建、门禁校验与跨节点验签共用）。
 * 严禁引入任何 Node I/O 或 UI 框架依赖，使用标准 WebCrypto 保持浏览器/Node 一致。
 */
import { normalizeLf } from './content.js';
import { isOneOf, isRecord } from './guards.js';

const textEncoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export const WORKFLOW_PACK_SPEC_VERSION = '0.1' as const;
export const MAX_WORKFLOW_BYTES = 65_536;

const BASE64URL_PUBKEY_RE = /^[A-Za-z0-9_-]{43,44}$/;
const SHA256_RE = /^sha256:[a-f0-9]{64}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+$/;
const KEY_ID_RE = /^[a-z0-9-]{4,32}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_OFFSET_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const WORKFLOW_SCENARIOS = [
  'noise-filter',
  'decision-audit',
  'local-distill',
  'periodic-watch',
] as const;
const MODEL_TIERS = ['local-small', 'flash', 'frontier'] as const;
const FS_MODES = ['read-only', 'workspace-write'] as const;
const NETWORK_MODES = ['none', 'allowlist'] as const;

const isWorkflowScenario = isOneOf(WORKFLOW_SCENARIOS);
const isModelTier = isOneOf(MODEL_TIERS);
const isFsMode = isOneOf(FS_MODES);
const isNetworkMode = isOneOf(NETWORK_MODES);

const ALLOWED_CAPABILITY_KEYS = new Set([
  'fsMode',
  'readGlobs',
  'writeDir',
  'network',
  'allowedDomains',
  'shell',
]);
const ALLOWED_IO_CONTRACT_KEYS = new Set([
  'immutableInputs',
  'onMissingInput',
  'inputs',
  'outputs',
]);
const ALLOWED_IO_INPUT_KEYS = new Set([
  'name',
  'path',
  'format',
  'required',
  'minFiles',
  'description',
]);
const ALLOWED_IO_OUTPUT_KEYS = new Set([
  'name',
  'path',
  'format',
  'schemaHint',
  'pipeCompatibleWith',
]);

export type WorkflowPackErrorCode =
  | 'INVALID_UTF8'
  | 'PAYLOAD_TOO_LARGE'
  | 'FORBIDDEN_UNICODE'
  | 'INVALID_FRONTMATTER'
  | 'UNKNOWN_CAPABILITY_FAIL_CLOSED'
  | 'UNSAFE_PATH_SCOPE'
  | 'RAW_HTML_NODE'
  | 'EXTERNAL_IMAGE_EXFIL'
  | 'UNSAFE_LINK_PROTOCOL'
  | 'MISSING_REQUIRED_SECTION'
  | 'INVALID_MANIFEST_SCHEMA'
  | 'INVALID_SIGNATURE'
  | 'UNVERIFIED_KEY_CHANGE'
  | 'CROSS_ORIGIN_WORKFLOW'
  | 'HASH_MISMATCH';

export interface WorkflowPackIssue {
  code: WorkflowPackErrorCode;
  message: string;
}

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
  author: {
    name: string;
    homepage: string;
    contact?: string;
  };
  identity: {
    keyId: string;
    algorithm: 'Ed25519';
    publicKey: string;
    previousKeyRotation?: NodeKeyRotation;
  };
  workflows: NodeWorkflowEntry[];
  endorsements?: NodeEndorsement[];
  updatedAt: string;
}

export interface BotNodeManifest extends BotNodeManifestUnsigned {
  signature: {
    keyId: string;
    algorithm: 'Ed25519';
    canonicalization: 'rfc8785';
    value: string;
  };
}

export function decodeStrictUtf8(input: Uint8Array | string): string {
  if (typeof input === 'string') return input;
  return strictUtf8Decoder.decode(input);
}

/** 严格 UTF-8 → 去可选 BOM → LF → Unicode NFC → 单尾部换行 */
export function canonicalizeWorkflowMarkdown(input: Uint8Array | string): string {
  let text = decodeStrictUtf8(input);
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  const normalized = normalizeLf(text).normalize('NFC').replace(/\n+$/, '');
  return `${normalized}\n`;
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

export async function signEd25519CanonicalBytes(
  payload: Uint8Array | string,
  privateKeyPkcs8Base64Url: string,
): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'pkcs8',
    toCopyBuffer(base64UrlToBytes(privateKeyPkcs8Base64Url)),
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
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
    if (pubBytes.byteLength !== 32) return false;
    const sigBytes = base64UrlToBytes(signatureBase64Url);
    if (sigBytes.byteLength !== 64) return false;
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      toCopyBuffer(pubBytes),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return await globalThis.crypto.subtle.verify(
      'Ed25519',
      key,
      toCopyBuffer(sigBytes),
      toCopyBuffer(payload),
    );
  } catch {
    return false;
  }
}

export function buildKeyRotationPayload(
  origin: string,
  previousPublicKey: string,
  newPublicKey: string,
  rotatedAt: string,
): string {
  return canonicalizeJsonRfc8785({
    type: 'bot-node-key-rotation-v0.1',
    origin,
    previousPublicKey,
    newPublicKey,
    rotatedAt,
  });
}

/** 校验工作区内纯净相对路径/Glob：禁止绝对路径、~、盘符、..、反斜杠、环境变量与控制字符 */
export function isSafeRelativeWorkspacePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('~') || trimmed.includes('\\')) return false;
  if (/^[a-zA-Z]:/.test(trimmed)) return false;
  if (/[$%`]/.test(trimmed)) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (trimmed.split('/').some((seg) => seg === '..')) return false;
  return trimmed.startsWith('./') || !trimmed.startsWith('.');
}

export function scanWorkflowRawSecurity(canonicalText: string): WorkflowPackIssue[] {
  const issues: WorkflowPackIssue[] = [];
  const byteLength = textEncoder.encode(canonicalText).byteLength;
  if (byteLength > MAX_WORKFLOW_BYTES) {
    issues.push({
      code: 'PAYLOAD_TOO_LARGE',
      message: `Workflow exceeds max allowed size (${byteLength} > ${MAX_WORKFLOW_BYTES} bytes)`,
    });
  }
  for (const ch of canonicalText) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp >= 0xe0000 && cp <= 0xe007f) {
      issues.push({ code: 'FORBIDDEN_UNICODE', message: `Forbidden Unicode Tag U+${cp.toString(16).toUpperCase()}` });
      break;
    }
    if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0x061c || cp === 0x200e || cp === 0x200f) {
      issues.push({ code: 'FORBIDDEN_UNICODE', message: `Forbidden BiDi control U+${cp.toString(16).toUpperCase()}` });
      break;
    }
    if ((cp >= 0x200b && cp <= 0x200d) || cp === 0x2060 || cp === 0xfeff) {
      issues.push({ code: 'FORBIDDEN_UNICODE', message: `Forbidden zero-width char U+${cp.toString(16).toUpperCase()}` });
      break;
    }
    if ((cp < 0x20 && cp !== 0x0a && cp !== 0x09) || (cp >= 0x7f && cp <= 0x9f)) {
      issues.push({ code: 'FORBIDDEN_UNICODE', message: `Forbidden control char U+${cp.toString(16).toUpperCase()}` });
      break;
    }
  }
  return issues;
}

const REQUIRED_SECTIONS = [
  { key: 'scope', pattern: /适用边界与禁区/ },
  { key: 'io', pattern: /本地文件\s*I\/O\s*契约/i },
  { key: 'prompt', pattern: /可执行任务指令/ },
  { key: 'verify', pattern: /脱敏试跑基线与人工验收清单/ },
] as const;

export function scanWorkflowMarkdownBody(markdownBody: string): WorkflowPackIssue[] {
  const issues: WorkflowPackIssue[] = [];
  const lines = normalizeLf(markdownBody).split('\n');
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let inVerifySection = false;
  let verifyChecklistCount = 0;
  const h2Headings: string[] = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().replace(new RegExp(`^${fenceChar}+$`), '') === '') {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;

    const h2 = line.match(/^##\s+(.+?)\s*#*$/);
    if (h2) {
      const headingText = h2[1]!.trim();
      h2Headings.push(headingText);
      inVerifySection = REQUIRED_SECTIONS[3].pattern.test(headingText);
    }

    if (inVerifySection && /^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(line)) {
      verifyChecklistCount += 1;
    }

    const withoutCode = line.replace(/`[^`]*`/g, '');
    if (/<!--|<(?:\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*)?\/?)>/.test(withoutCode)) {
      issues.push({ code: 'RAW_HTML_NODE', message: `Raw HTML or comment forbidden: ${line.trim().slice(0, 80)}` });
    }
    for (const match of withoutCode.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)) {
      const url = match[1]!.toLowerCase();
      if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('//') || url.startsWith('data:')) {
        issues.push({ code: 'EXTERNAL_IMAGE_EXFIL', message: `External/data image forbidden: ${match[1]}` });
      }
    }
    if (/!\[[^\]]*\]\[[^\]]*\]/.test(withoutCode)) {
      issues.push({ code: 'EXTERNAL_IMAGE_EXFIL', message: 'Reference-style images are forbidden' });
    }
    for (const match of withoutCode.matchAll(/(?<!!)\[[^\]]*\]\(\s*([^)\s]+)/g)) {
      const url = match[1]!.toLowerCase();
      if (url.startsWith('javascript:') || url.startsWith('data:') || url.startsWith('vbscript:')) {
        issues.push({ code: 'UNSAFE_LINK_PROTOCOL', message: `Unsafe link protocol forbidden: ${match[1]}` });
      }
    }
  }

  for (const section of REQUIRED_SECTIONS) {
    if (!h2Headings.some((title) => section.pattern.test(title))) {
      issues.push({ code: 'MISSING_REQUIRED_SECTION', message: `Missing required H2 section: ${section.pattern.source}` });
    }
  }
  if (verifyChecklistCount < 2) {
    issues.push({
      code: 'MISSING_REQUIRED_SECTION',
      message: `Section 4 requires at least 2 checklist items (- [ ]), found ${verifyChecklistCount}`,
    });
  }
  return issues;
}

function unknownKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): string[] {
  return Object.keys(record).filter((key) => !allowed.has(key));
}

function isNonEmptyBoundedString(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

export function validateWorkflowFrontmatter(
  data: Record<string, unknown>,
): { ok: true; frontmatter: WorkflowPackFrontmatter } | { ok: false; issues: WorkflowPackIssue[] } {
  const issues: WorkflowPackIssue[] = [];
  if (data.packSpec !== WORKFLOW_PACK_SPEC_VERSION) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'packSpec must be "0.1"' });
  }
  if (typeof data.id !== 'string' || !SLUG_RE.test(data.id)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'id must be a valid lowercase kebab-case slug' });
  }
  if (typeof data.version !== 'string' || !SEMVER_RE.test(data.version)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'version must be semver (x.y.z)' });
  }
  if (!isNonEmptyBoundedString(data.title, 2, 120)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'title must be 2..120 chars' });
  }
  if (!isWorkflowScenario(data.scenario)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'scenario must be a valid workflow scenario' });
  }
  if (!isNonEmptyBoundedString(data.summary, 8, 300)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'summary must be 8..300 chars' });
  }
  if (!isModelTier(data.minModelTier)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'minModelTier must be local-small | flash | frontier' });
  }
  if (data.cleanSessionRequired !== true) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'cleanSessionRequired must be true' });
  }
  if (data.updatedAt !== undefined && (typeof data.updatedAt !== 'string' || !ISO_DATETIME_OFFSET_RE.test(data.updatedAt))) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'updatedAt must be ISO-8601 datetime with timezone' });
  }

  const capRaw = data.capabilities;
  let capabilities: WorkflowCapabilities | null = null;
  if (!isRecord(capRaw)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities must be an object' });
  } else {
    for (const extra of unknownKeys(capRaw, ALLOWED_CAPABILITY_KEYS)) {
      issues.push({ code: 'UNKNOWN_CAPABILITY_FAIL_CLOSED', message: `Unknown capability key forbidden: ${extra}` });
    }
    const readGlobs = Array.isArray(capRaw.readGlobs) && capRaw.readGlobs.every((g) => typeof g === 'string' && g.length > 0)
      ? (capRaw.readGlobs as string[])
      : null;
    const allowedDomains = capRaw.allowedDomains === undefined
      ? []
      : Array.isArray(capRaw.allowedDomains) && capRaw.allowedDomains.every((d) => typeof d === 'string' && d.length > 0)
        ? (capRaw.allowedDomains as string[])
        : null;
    const shell = capRaw.shell === undefined ? false : typeof capRaw.shell === 'boolean' ? capRaw.shell : null;
    if (!isFsMode(capRaw.fsMode)) issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities.fsMode invalid' });
    if (!readGlobs || readGlobs.length > 20) issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities.readGlobs invalid' });
    if (!isNetworkMode(capRaw.network)) issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities.network invalid' });
    if (!allowedDomains || allowedDomains.length > 20) issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities.allowedDomains invalid' });
    if (shell === null) issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities.shell must be boolean' });
    if (capRaw.writeDir !== undefined && typeof capRaw.writeDir !== 'string') {
      issues.push({ code: 'INVALID_FRONTMATTER', message: 'capabilities.writeDir must be string' });
    }

    if (readGlobs) {
      for (const glob of readGlobs) {
        if (!isSafeRelativeWorkspacePath(glob)) {
          issues.push({ code: 'UNSAFE_PATH_SCOPE', message: `Unsafe readGlob outside workspace: ${glob}` });
        }
      }
    }
    if (capRaw.fsMode === 'read-only' && capRaw.writeDir !== undefined) {
      issues.push({ code: 'UNSAFE_PATH_SCOPE', message: 'writeDir must not be set when fsMode is read-only' });
    } else if (capRaw.fsMode === 'workspace-write') {
      if (typeof capRaw.writeDir !== 'string' || !isSafeRelativeWorkspacePath(capRaw.writeDir)) {
        issues.push({ code: 'UNSAFE_PATH_SCOPE', message: `Unsafe or missing writeDir: ${String(capRaw.writeDir)}` });
      }
    }
    if (isFsMode(capRaw.fsMode) && readGlobs && isNetworkMode(capRaw.network) && allowedDomains && shell !== null) {
      capabilities = {
        fsMode: capRaw.fsMode,
        readGlobs,
        ...(typeof capRaw.writeDir === 'string' ? { writeDir: capRaw.writeDir } : {}),
        network: capRaw.network,
        allowedDomains,
        shell,
      };
    }
  }

  const ioRaw = data.ioContract;
  let ioContract: WorkflowIoContract | null = null;
  if (!isRecord(ioRaw)) {
    issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract must be an object' });
  } else {
    for (const extra of unknownKeys(ioRaw, ALLOWED_IO_CONTRACT_KEYS)) {
      issues.push({ code: 'INVALID_FRONTMATTER', message: `Unexpected ioContract key: ${extra}` });
    }
    if (ioRaw.immutableInputs !== true) issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract.immutableInputs must be true' });
    if (ioRaw.onMissingInput !== 'halt_and_report') {
      issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract.onMissingInput must be "halt_and_report"' });
    }
    const inputs: WorkflowIoInput[] = [];
    if (!Array.isArray(ioRaw.inputs) || ioRaw.inputs.length < 1 || ioRaw.inputs.length > 20) {
      issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract.inputs must have 1..20 items' });
    } else {
      for (const entry of ioRaw.inputs) {
        if (!isRecord(entry) || unknownKeys(entry, ALLOWED_IO_INPUT_KEYS).length > 0) {
          issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract.inputs entry invalid' });
          continue;
        }
        if (
          !isNonEmptyBoundedString(entry.name, 1, 64) ||
          typeof entry.path !== 'string' ||
          !isNonEmptyBoundedString(entry.format, 1, 32) ||
          typeof entry.required !== 'boolean' ||
          !isNonEmptyBoundedString(entry.description, 1, 200) ||
          (entry.minFiles !== undefined && (!Number.isInteger(entry.minFiles) || (entry.minFiles as number) < 1))
        ) {
          issues.push({ code: 'INVALID_FRONTMATTER', message: `ioContract input "${String(entry.name)}" has invalid fields` });
          continue;
        }
        if (!isSafeRelativeWorkspacePath(entry.path)) {
          issues.push({ code: 'UNSAFE_PATH_SCOPE', message: `Unsafe ioContract input path: ${entry.path}` });
        }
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
      issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract.outputs must have 1..10 items' });
    } else {
      for (const entry of ioRaw.outputs) {
        if (!isRecord(entry) || unknownKeys(entry, ALLOWED_IO_OUTPUT_KEYS).length > 0) {
          issues.push({ code: 'INVALID_FRONTMATTER', message: 'ioContract.outputs entry invalid' });
          continue;
        }
        const pipeOk = entry.pipeCompatibleWith === undefined ||
          (Array.isArray(entry.pipeCompatibleWith) && entry.pipeCompatibleWith.every((s) => typeof s === 'string' && SLUG_RE.test(s)));
        if (
          !isNonEmptyBoundedString(entry.name, 1, 64) ||
          typeof entry.path !== 'string' ||
          !isNonEmptyBoundedString(entry.format, 1, 32) ||
          !isNonEmptyBoundedString(entry.schemaHint, 1, 300) ||
          !pipeOk
        ) {
          issues.push({ code: 'INVALID_FRONTMATTER', message: `ioContract output "${String(entry.name)}" has invalid fields` });
          continue;
        }
        if (!isSafeRelativeWorkspacePath(entry.path)) {
          issues.push({ code: 'UNSAFE_PATH_SCOPE', message: `Unsafe ioContract output path: ${entry.path}` });
        }
        outputs.push({
          name: entry.name,
          path: entry.path,
          format: entry.format,
          schemaHint: entry.schemaHint,
          ...(Array.isArray(entry.pipeCompatibleWith) ? { pipeCompatibleWith: entry.pipeCompatibleWith as string[] } : {}),
        });
      }
    }
    if (ioRaw.immutableInputs === true && ioRaw.onMissingInput === 'halt_and_report' && inputs.length > 0 && outputs.length > 0) {
      ioContract = { immutableInputs: true, onMissingInput: 'halt_and_report', inputs, outputs };
    }
  }

  if (issues.length > 0 || !capabilities || !ioContract) {
    return { ok: false, issues };
  }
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
    const hashed = await hashWorkflowMarkdown(input.rawInput);
    canonical = hashed.canonical;
    canonicalSha256 = hashed.canonicalSha256;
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

export async function validateBotNodeManifest(
  rawManifest: unknown,
  options?: { expectedOrigin?: string; anchoredPublicKey?: string },
): Promise<VerifyBotNodeManifestResult> {
  const issues: WorkflowPackIssue[] = [];
  if (!isRecord(rawManifest)) {
    return { ok: false, issues: [{ code: 'INVALID_MANIFEST_SCHEMA', message: 'Manifest must be an object' }] };
  }
  const allowedTop = new Set(['specVersion', 'origin', 'author', 'identity', 'workflows', 'endorsements', 'updatedAt', 'signature']);
  for (const extra of unknownKeys(rawManifest, allowedTop)) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: `Unexpected manifest key: ${extra}` });
  }
  if (rawManifest.specVersion !== '0.1') issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'specVersion must be "0.1"' });
  if (typeof rawManifest.origin !== 'string' || !ORIGIN_RE.test(rawManifest.origin)) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'origin must match https://<host>' });
  }
  if (typeof rawManifest.updatedAt !== 'string' || !ISO_DATETIME_OFFSET_RE.test(rawManifest.updatedAt)) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'updatedAt must be ISO-8601 datetime with timezone' });
  }

  const author = rawManifest.author;
  if (
    !isRecord(author) ||
    unknownKeys(author, new Set(['name', 'homepage', 'contact'])).length > 0 ||
    !isNonEmptyBoundedString(author.name, 1, 64) ||
    !parseHttpsUrl(author.homepage) ||
    (author.contact !== undefined && (typeof author.contact !== 'string' || author.contact.length > 128))
  ) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'author invalid' });
  }

  const identity = rawManifest.identity;
  if (
    !isRecord(identity) ||
    unknownKeys(identity, new Set(['keyId', 'algorithm', 'publicKey', 'previousKeyRotation'])).length > 0 ||
    typeof identity.keyId !== 'string' ||
    !KEY_ID_RE.test(identity.keyId) ||
    identity.algorithm !== 'Ed25519' ||
    typeof identity.publicKey !== 'string' ||
    !BASE64URL_PUBKEY_RE.test(identity.publicKey)
  ) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'identity invalid' });
  } else if (identity.previousKeyRotation !== undefined) {
    const rot = identity.previousKeyRotation;
    if (
      !isRecord(rot) ||
      unknownKeys(rot, new Set(['previousPublicKey', 'rotatedAt', 'signedByPreviousKey'])).length > 0 ||
      typeof rot.previousPublicKey !== 'string' ||
      !BASE64URL_PUBKEY_RE.test(rot.previousPublicKey) ||
      typeof rot.rotatedAt !== 'string' ||
      !ISO_DATETIME_OFFSET_RE.test(rot.rotatedAt) ||
      typeof rot.signedByPreviousKey !== 'string' ||
      rot.signedByPreviousKey.length < 64
    ) {
      issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'identity.previousKeyRotation invalid' });
    }
  }

  const workflows = rawManifest.workflows;
  if (!Array.isArray(workflows) || workflows.length < 1 || workflows.length > 100) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'workflows must have 1..100 items' });
  } else {
    const allowedWf = new Set(['id', 'version', 'title', 'pageUrl', 'rawUrl', 'canonicalSha256', 'updatedAt']);
    for (const wf of workflows) {
      if (!isRecord(wf) || unknownKeys(wf, allowedWf).length > 0) {
        issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'workflow entry has unexpected shape' });
        continue;
      }
      const pageParsed = parseHttpsUrl(wf.pageUrl);
      const rawParsed = parseHttpsUrl(wf.rawUrl);
      if (
        typeof wf.id !== 'string' ||
        !SLUG_RE.test(wf.id) ||
        typeof wf.version !== 'string' ||
        !SEMVER_RE.test(wf.version) ||
        !isNonEmptyBoundedString(wf.title, 2, 120) ||
        !pageParsed ||
        !rawParsed ||
        !rawParsed.pathname.endsWith('.md') ||
        typeof wf.canonicalSha256 !== 'string' ||
        !SHA256_RE.test(wf.canonicalSha256) ||
        typeof wf.updatedAt !== 'string' ||
        !ISO_DATETIME_OFFSET_RE.test(wf.updatedAt)
      ) {
        issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: `workflow entry "${String(wf.id)}" invalid` });
      }
    }
  }

  if (rawManifest.endorsements !== undefined) {
    if (!Array.isArray(rawManifest.endorsements) || rawManifest.endorsements.length > 50) {
      issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'endorsements must be array <= 50' });
    } else {
      const allowedEnd = new Set(['origin', 'publicKey', 'reason', 'since']);
      for (const end of rawManifest.endorsements) {
        if (
          !isRecord(end) ||
          unknownKeys(end, allowedEnd).length > 0 ||
          typeof end.origin !== 'string' ||
          !ORIGIN_RE.test(end.origin) ||
          typeof end.publicKey !== 'string' ||
          !BASE64URL_PUBKEY_RE.test(end.publicKey) ||
          !isNonEmptyBoundedString(end.reason, 4, 200) ||
          typeof end.since !== 'string' ||
          !ISO_DATE_RE.test(end.since)
        ) {
          issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'endorsement entry invalid' });
        }
      }
    }
  }

  const sig = rawManifest.signature;
  if (
    !isRecord(sig) ||
    unknownKeys(sig, new Set(['keyId', 'algorithm', 'canonicalization', 'value'])).length > 0 ||
    !isNonEmptyBoundedString(sig.keyId, 1, 64) ||
    sig.algorithm !== 'Ed25519' ||
    sig.canonicalization !== 'rfc8785' ||
    typeof sig.value !== 'string' ||
    sig.value.length < 64
  ) {
    issues.push({ code: 'INVALID_MANIFEST_SCHEMA', message: 'signature invalid' });
  }

  if (issues.length > 0) return { ok: false, issues };

  const manifest = rawManifest as unknown as BotNodeManifest;
  if (options?.expectedOrigin && manifest.origin !== options.expectedOrigin) {
    issues.push({
      code: 'CROSS_ORIGIN_WORKFLOW',
      message: `Manifest origin ${manifest.origin} does not match expected ${options.expectedOrigin}`,
    });
  }
  for (const wf of manifest.workflows) {
    if (new URL(wf.pageUrl).origin !== manifest.origin) {
      issues.push({ code: 'CROSS_ORIGIN_WORKFLOW', message: `Workflow ${wf.id} pageUrl origin mismatch` });
    }
    if (new URL(wf.rawUrl).origin !== manifest.origin) {
      issues.push({ code: 'CROSS_ORIGIN_WORKFLOW', message: `Workflow ${wf.id} rawUrl origin mismatch` });
    }
  }
  if (manifest.signature.keyId !== manifest.identity.keyId) {
    issues.push({ code: 'INVALID_SIGNATURE', message: 'signature.keyId does not match identity.keyId' });
  }
  if (issues.length > 0) return { ok: false, issues };

  const { signature, ...unsignedManifest } = manifest;
  const canonicalManifestJson = canonicalizeJsonRfc8785(unsignedManifest);
  const sigOk = await verifyEd25519CanonicalBytes(
    canonicalManifestJson,
    signature.value,
    manifest.identity.publicKey,
  );
  if (!sigOk) {
    return { ok: false, issues: [{ code: 'INVALID_SIGNATURE', message: 'Ed25519 manifest signature invalid' }] };
  }

  if (options?.anchoredPublicKey && options.anchoredPublicKey !== manifest.identity.publicKey) {
    const rotation = manifest.identity.previousKeyRotation;
    if (!rotation || rotation.previousPublicKey !== options.anchoredPublicKey) {
      return {
        ok: false,
        issues: [{ code: 'UNVERIFIED_KEY_CHANGE', message: 'Public key changed without valid previousKeyRotation' }],
      };
    }
    const rotationPayload = buildKeyRotationPayload(
      manifest.origin,
      rotation.previousPublicKey,
      manifest.identity.publicKey,
      rotation.rotatedAt,
    );
    const rotationOk = await verifyEd25519CanonicalBytes(
      rotationPayload,
      rotation.signedByPreviousKey,
      options.anchoredPublicKey,
    );
    if (!rotationOk) {
      return {
        ok: false,
        issues: [{ code: 'UNVERIFIED_KEY_CHANGE', message: 'previousKeyRotation signature verification failed' }],
      };
    }
  }

  return { ok: true, manifest, canonicalManifestJson };
}
