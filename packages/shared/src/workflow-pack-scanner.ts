/**
 * Bot Workflow Pack v0.1 原始文本安全与 CommonMark 扫描器（纯函数，无 IO）。
 */
import { normalizeLf } from './content.js';

const textEncoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export const MAX_WORKFLOW_BYTES = 65_536;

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

/** 校验工作区内纯净相对路径/Glob：禁止绝对路径、~、盘符、..、反斜杠、隐藏点文件、环境变量与控制字符 */
export function isSafeRelativeWorkspacePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('~') || trimmed.includes('\\')) return false;
  if (/^[a-zA-Z]:/.test(trimmed)) return false;
  if (/[$%`]/.test(trimmed)) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  const withoutDotSlash = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  if (!withoutDotSlash || withoutDotSlash.startsWith('/')) return false;
  const segments = withoutDotSlash.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.startsWith('.')) return false;
  }
  return true;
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

const NAMED_SCHEME_ENTITIES: Record<string, string> = {
  colon: ':',
  sol: '/',
  tab: '\t',
  newline: '\n',
  amp: '&',
  bsol: '\\',
};

const ASCII_PUNCTUATION = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');

const RAW_HTML_RE = /<!--|<![a-zA-Z\[]|<\?|<\/?[a-zA-Z][a-zA-Z0-9-]*(?:[\s/][^>]*)?>/;
const REF_DEF_RE =
  /^(?:[ \t]{0,3}>)*[ \t]{0,3}\[(?:\\.|[^\]\\])+\]:[ \t]*(?:\n(?:[ \t]{0,3}>)*[ \t]*)?(<[^>\n]+>|[^\s]+)/gm;

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) backslashes += 1;
  return (backslashes & 1) === 1;
}

/**
 * 按 CommonMark §2.4 + §6.1 剥离段落内等长闭合反引号代码片段（O(N)）：
 * - 正确尊重开启反引号前的反斜杠转义（如 \`<script>` 不构成代码片段）；
 * - 支持同段落内跨行代码片段，并保留换行结构以免影响后续行首锚点；
 * - 失败长度缓存确保对抗性大量反引号输入保持线性时间。
 */
export function stripCommonMarkCodeSpans(block: string): string {
  if (!block.includes('`')) return block;
  let out = '';
  let i = 0;
  const failedLens = new Set<number>();

  while (i < block.length) {
    const ch = block[i]!;
    if (ch === '\\' && i + 1 < block.length && ASCII_PUNCTUATION.has(block[i + 1]!)) {
      out += ch + block[i + 1]!;
      i += 2;
      continue;
    }
    if (ch !== '`') {
      out += ch;
      i += 1;
      continue;
    }

    let openEnd = i;
    while (openEnd < block.length && block[openEnd] === '`') openEnd += 1;
    const tickCount = openEnd - i;

    if (failedLens.has(tickCount)) {
      out += block.slice(i, openEnd);
      i = openEnd;
      continue;
    }

    let search = openEnd;
    let closeEnd = -1;
    while (search < block.length) {
      const nextTick = block.indexOf('`', search);
      if (nextTick < 0) break;
      let runEnd = nextTick;
      while (runEnd < block.length && block[runEnd] === '`') runEnd += 1;
      if (runEnd - nextTick === tickCount) {
        closeEnd = runEnd;
        break;
      }
      search = runEnd;
    }

    if (closeEnd >= 0) {
      let newlines = '';
      for (let k = i; k < closeEnd; k += 1) {
        if (block[k] === '\n') newlines += '\n';
      }
      out += newlines ? ` ${newlines} ` : ' ';
      i = closeEnd;
    } else {
      failedLens.add(tickCount);
      out += block.slice(i, openEnd);
      i = openEnd;
    }
  }
  return out;
}

function parseInlineLinkDestination(text: string, openParenIndex: number): string | null {
  let i = openParenIndex + 1;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n')) i += 1;
  if (i >= text.length || text[i] === ')') return '';

  if (text[i] === '<') {
    const start = i;
    i += 1;
    while (i < text.length && text[i] !== '\n') {
      if (text[i] === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (text[i] === '>') return text.slice(start, i + 1);
      i += 1;
    }
    return null;
  }

  const start = i;
  let parenDepth = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n') break;
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    }
    i += 1;
  }
  return text.slice(start, i);
}

function normalizeMarkdownUrlDestination(rawDest: string): string {
  const trimmed = rawDest.trim();
  const unwrapped = trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1).trim() : trimmed;
  return unwrapped
    .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => NAMED_SCHEME_ENTITIES[name.toLowerCase()] ?? full)
    .replace(/[\u0000-\u0020\u007f]+/g, '')
    .toLowerCase();
}

function isExternalOrDataImageUrl(normalizedUrl: string): boolean {
  return (
    normalizedUrl.startsWith('http://') ||
    normalizedUrl.startsWith('https://') ||
    normalizedUrl.startsWith('//') ||
    normalizedUrl.startsWith('data:')
  );
}

function isUnsafeLinkProtocol(normalizedUrl: string): boolean {
  return (
    normalizedUrl.startsWith('javascript:') ||
    normalizedUrl.startsWith('data:') ||
    normalizedUrl.startsWith('vbscript:')
  );
}

/** O(N) 栈匹配扫描段落内全部内联/引用链接与图片（支持任意层嵌套方括号、反斜杠转义与跨行目的地）。 */
export function scanMarkdownLinksAndImages(block: string, issues: WorkflowPackIssue[]): void {
  if (!block.includes('[')) return;
  const closeFor = new Int32Array(block.length).fill(-1);
  const stack: number[] = [];

  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i]!;
    if (ch === '\\' && i + 1 < block.length) {
      i += 1;
      continue;
    }
    if (ch === '[') {
      stack.push(i);
    } else if (ch === ']' && stack.length > 0) {
      closeFor[stack.pop()!] = i;
    }
  }

  for (let i = 0; i < block.length; i += 1) {
    const closeIdx = closeFor[i]!;
    if (closeIdx < 0) continue;
    const isImage = i > 0 && block[i - 1] === '!' && !isEscapedAt(block, i - 1);
    if (block[closeIdx + 1] === '(') {
      const rawDest = parseInlineLinkDestination(block, closeIdx + 1);
      if (rawDest !== null) {
        const url = normalizeMarkdownUrlDestination(rawDest);
        if (isImage) {
          if (isExternalOrDataImageUrl(url)) {
            issues.push({ code: 'EXTERNAL_IMAGE_EXFIL', message: `External/data image forbidden: ${rawDest}` });
          } else if (isUnsafeLinkProtocol(url)) {
            issues.push({ code: 'UNSAFE_LINK_PROTOCOL', message: `Unsafe image protocol forbidden: ${rawDest}` });
          }
        } else if (isUnsafeLinkProtocol(url)) {
          issues.push({ code: 'UNSAFE_LINK_PROTOCOL', message: `Unsafe link protocol forbidden: ${rawDest}` });
        }
      }
    } else if (isImage) {
      issues.push({ code: 'EXTERNAL_IMAGE_EXFIL', message: 'Reference-style images are forbidden' });
    }
  }
}

export function scanWorkflowMarkdownBody(markdownBody: string): WorkflowPackIssue[] {
  const issues: WorkflowPackIssue[] = [];
  const lines = normalizeLf(markdownBody).split('\n');
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let inVerifySection = false;
  let verifyChecklistCount = 0;
  const h2Headings: string[] = [];
  const nonFenceLines: string[] = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const rest = fenceMatch[2] ?? '';
      if (!fenceChar) {
        // CommonMark §4.5：反引号围栏的 info string 不能包含反引号，否则它不是围栏代码块
        if (marker[0] !== '`' || !rest.includes('`')) {
          fenceChar = marker[0]!;
          fenceLen = marker.length;
          nonFenceLines.push('');
          continue;
        }
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === '') {
        fenceChar = null;
        fenceLen = 0;
        nonFenceLines.push('');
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

    nonFenceLines.push(line);
  }

  const blocks = nonFenceLines.join('\n').split(/\n[ \t]*\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;

    REF_DEF_RE.lastIndex = 0;
    for (const refDef of block.matchAll(REF_DEF_RE)) {
      const normalizedRefUrl = normalizeMarkdownUrlDestination(refDef[1]!);
      if (isUnsafeLinkProtocol(normalizedRefUrl)) {
        issues.push({ code: 'UNSAFE_LINK_PROTOCOL', message: `Unsafe reference link protocol forbidden: ${refDef[1]}` });
      }
    }

    const withoutCode = stripCommonMarkCodeSpans(block);
    const rawHtmlMatch = withoutCode.match(RAW_HTML_RE);
    if (rawHtmlMatch) {
      issues.push({
        code: 'RAW_HTML_NODE',
        message: `Raw HTML or comment forbidden: ${rawHtmlMatch[0].replace(/\s+/g, ' ').slice(0, 80)}`,
      });
    }

    scanMarkdownLinksAndImages(withoutCode, issues);

    for (const match of withoutCode.matchAll(/<\s*([^>\s]+)\s*>/g)) {
      const url = normalizeMarkdownUrlDestination(match[1]!);
      if (isUnsafeLinkProtocol(url)) {
        issues.push({ code: 'UNSAFE_LINK_PROTOCOL', message: `Unsafe autolink protocol forbidden: ${match[0]}` });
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
