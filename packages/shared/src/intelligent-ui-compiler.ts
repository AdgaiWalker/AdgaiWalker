/**
 * Intelligent UI 流式编译器：
 * 在模型流式输出 Markdown 时识别 ```` ```walker-ui ```` 与 ```` ```walker-meta ```` 围栏块。
 * - 支持任意分片边界（前瞻缓存避免将半截围栏标记泄露给前端）
 * - 支持 `finish()` 时自动闭合未收尾的围栏并做受控 JSON 容错修复
 * - 所有 UI 块均经 `sanitizeIntelligentUiBlock` fail-closed 核验，无效结构静默丢弃
 * - `markdownText` 仅保留纯净 Markdown 正文（不含任何 walker-ui/walker-meta 围栏原文）
 */
import { isRecord } from './guards.js';
import {
  collectCitationsFromUiBlock,
  flattenDecorativeUiBlockToMarkdown,
  isDecorativeProseUiBlock,
  normalizeInlineLatexArrows,
  sanitizeIntelligentUiBlock,
  type IntelligentUiBlock,
  type IntakeReplySegment,
} from './intelligent-ui.js';

export interface IntelligentUiMeta {
  bucketId?: string;
  quickReplies?: string[];
  citations?: string[];
}

export interface IntelligentUiCompilerOptions {
  citableTitles: ReadonlyMap<string, string>;
  onDelta?: (markdownDelta: string) => void;
  onUiBlock?: (block: IntelligentUiBlock) => void;
}

export interface IntelligentUiCompileResult {
  markdownText: string;
  segments: IntakeReplySegment[];
  uiBlocks: IntelligentUiBlock[];
  citations: Array<{ slug: string; title: string }>;
  meta: IntelligentUiMeta;
}

const VALID_BUCKETS = new Set(['learn-ai', 'writing', 'coding', 'form', 'productivity', 'default']);
const FENCE_MARKERS = [
  { kind: 'ui' as const, tag: '```walker-ui' },
  { kind: 'meta' as const, tag: '```walker-meta' },
];
const MAX_FENCE_TAG_LEN = Math.max(...FENCE_MARKERS.map((m) => m.tag.length), 18);
const CODE_BLOCK_REDACTED_NOTICE = '\n（站内助手不输出大段源码，仅提供思路与简短命令）\n';
const BLOCKED_CODE_LANG_RE = /^(?:python|py|javascript|js|typescript|ts|tsx|jsx|java|go|golang|rust|rs|c|cpp|cc|csharp|cs|php|ruby|rb|sql|html|css|scss|bash|sh|zsh|powershell|yaml|yml|xml|svg)$/i;

function tryParseJsonWithRecovery(raw: string, allowAutoClose: boolean): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    if (!allowAutoClose) return null;
  }

  // 去除末尾多余逗号后尝试补齐未闭合的字符串/括号
  let candidate = trimmed.replace(/,\s*$/, '');
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if ((ch === '}' || ch === ']') && stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
    }
  }
  if (inString) candidate += '"';
  candidate = candidate.replace(/,\s*$/, '');
  while (stack.length > 0) {
    candidate += stack.pop()!;
  }
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

function sanitizeMeta(raw: unknown): IntelligentUiMeta {
  if (!isRecord(raw)) return {};
  const meta: IntelligentUiMeta = {};
  if (typeof raw.bucketId === 'string' && VALID_BUCKETS.has(raw.bucketId.trim())) {
    meta.bucketId = raw.bucketId.trim();
  }
  if (Array.isArray(raw.quickReplies)) {
    meta.quickReplies = raw.quickReplies
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length >= 2 && item.length <= 28)
      .slice(0, 3);
  }
  if (Array.isArray(raw.citations)) {
    meta.citations = raw.citations
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 3);
  }
  return meta;
}

const COMPLETE_LATEX_ARROW_END_RE = /\$\s*\\(?:rightarrow|to|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow)\s*\$$/;
const PARTIAL_LATEX_ARROW_RE = /\$\s*(?:\\(?:r|ri|rig|righ|right|righta|rightar|rightarr|rightarro|rightarrow|t|to|R|Ri|Rig|Righ|Right|Righta|Rightar|Rightarr|Rightarro|Rightarrow|l|le|lef|left|lefta|leftar|leftarr|leftarro|leftarrow|leftr|leftri|leftrig|leftrigh|leftrightarrow|L|Le|Lef|Left|Lefta|Leftar|Leftarr|Leftarro|Leftarrow|Leftr|Leftri|Leftrig|Leftrigh|Leftrightarrow)?\s*)?$/;

function safePartialFenceLength(buffer: string): number {
  const arrowHold = COMPLETE_LATEX_ARROW_END_RE.test(buffer)
    ? 0
    : (buffer.match(PARTIAL_LATEX_ARROW_RE)?.[0].length ?? 0);
  const maxCheck = Math.min(buffer.length, MAX_FENCE_TAG_LEN + 1);
  for (let len = maxCheck; len >= 1; len -= 1) {
    const suffix = buffer.slice(buffer.length - len);
    // 只有行首或换行后出现的 ` 才可能是围栏起点
    const charBefore = buffer.length - len - 1 >= 0 ? buffer[buffer.length - len - 1] : '\n';
    if (charBefore !== '\n') continue;
    if (suffix === '`' || suffix === '``' || (suffix.startsWith('```') && !suffix.includes('\n'))) {
      return Math.max(len, arrowHold);
    }
    for (const marker of FENCE_MARKERS) {
      if (marker.tag.startsWith(suffix) || (suffix.startsWith(marker.tag) && /^[\t ]*$/.test(suffix.slice(marker.tag.length)))) {
        return Math.max(len, arrowHold);
      }
    }
  }
  return arrowHold;
}

function matchFenceOpen(buffer: string): { index: number; end: number; kind: 'ui' | 'meta' | 'code'; lang: string } | null {
  let pos = 0;
  while (pos < buffer.length) {
    const isLineStart = pos === 0 || buffer[pos - 1] === '\n';
    if (isLineStart && buffer.startsWith('```', pos)) {
      const nlIdx = buffer.indexOf('\n', pos + 3);
      if (nlIdx === -1) return null;
      const header = buffer.slice(pos + 3, nlIdx).replace(/\r$/, '').trim();
      for (const marker of FENCE_MARKERS) {
        if (header === marker.tag.slice(3)) {
          return { index: pos, end: nlIdx + 1, kind: marker.kind, lang: header };
        }
      }
      if (/^[a-zA-Z0-9_+-]*$/.test(header)) {
        return { index: pos, end: nlIdx + 1, kind: 'code', lang: header };
      }
    }
    const nextNl = buffer.indexOf('\n', pos);
    if (nextNl === -1) break;
    pos = nextNl + 1;
  }
  return null;
}

function matchFenceClose(buffer: string): { index: number; end: number } | null {
  let pos = 0;
  while (pos < buffer.length) {
    const isLineStart = pos === 0 || buffer[pos - 1] === '\n';
    if (isLineStart && buffer.startsWith('```', pos)) {
      const nlIdx = buffer.indexOf('\n', pos + 3);
      if (nlIdx !== -1 && /^[\t ]*\r?$/.test(buffer.slice(pos + 3, nlIdx))) {
        return { index: pos, end: nlIdx + 1 };
      }
      if (nlIdx === -1 && /^[\t ]*\r?$/.test(buffer.slice(pos + 3))) {
        return { index: pos, end: buffer.length };
      }
    }
    const nextNl = buffer.indexOf('\n', pos);
    if (nextNl === -1) break;
    pos = nextNl + 1;
  }
  return null;
}

export function createIntelligentUiStreamCompiler(options: IntelligentUiCompilerOptions) {
  let mode: 'prose' | 'ui' | 'meta' | 'code' = 'prose';
  let currentCodeLang = '';
  let buffer = '';
  let markdownText = '';
  let uiCounter = 0;
  const segments: IntakeReplySegment[] = [];
  const uiBlocks: IntelligentUiBlock[] = [];
  const flattenedCitations: Array<{ slug: string; title: string }> = [];
  let meta: IntelligentUiMeta = {};

  const emitMarkdown = (rawText: string) => {
    const text = normalizeInlineLatexArrows(rawText);
    if (!text) return;
    const last = segments[segments.length - 1];
    if (
      (hadDroppedUiBlock || (last && last.type === 'ui')) &&
      markdownText.length > 0 &&
      !markdownText.endsWith('\n\n') &&
      !text.startsWith('\n')
    ) {
      markdownText += markdownText.endsWith('\n') ? '\n' : '\n\n';
    }
    hadDroppedUiBlock = false;
    markdownText += text;
    if (last && last.type === 'markdown') {
      last.text += text;
    } else {
      segments.push({ type: 'markdown', text });
    }
    options.onDelta?.(text);
  };

  let hadDroppedUiBlock = false;
  const finalizeCodeBlock = (lang: string, rawPayload: string) => {
    const body = rawPayload.replace(/\r\n/g, '\n');
    const lineCount = body.trim().split('\n').filter(Boolean).length;
    const isBlocked =
      BLOCKED_CODE_LANG_RE.test(lang) ||
      body.trim().length > 240 ||
      lineCount > 6;
    if (isBlocked) {
      hadDroppedUiBlock = true;
      emitMarkdown(CODE_BLOCK_REDACTED_NOTICE.trim());
      return;
    }
    const fenced = `\`\`\`${lang}\n${body.endsWith('\n') ? body : `${body}\n`}\`\`\`\n`;
    emitMarkdown(fenced);
  };

  const finalizeBlock = (kind: 'ui' | 'meta', rawPayload: string, allowAutoClose: boolean) => {
    const parsed = tryParseJsonWithRecovery(rawPayload, allowAutoClose);
    if (!parsed) {
      if (kind === 'ui') hadDroppedUiBlock = true;
      return;
    }
    if (kind === 'meta') {
      meta = { ...meta, ...sanitizeMeta(parsed) };
      return;
    }
    uiCounter += 1;
    const block = sanitizeIntelligentUiBlock(parsed, {
      citableTitles: options.citableTitles,
      fallbackId: `iui-${uiCounter}`,
    });
    if (!block) {
      hadDroppedUiBlock = true;
      return;
    }
    if (isDecorativeProseUiBlock(block)) {
      flattenedCitations.push(...collectCitationsFromUiBlock(block));
      const md = flattenDecorativeUiBlockToMarkdown(block);
      hadDroppedUiBlock = true;
      if (md) emitMarkdown(md);
      return;
    }
    uiBlocks.push(block);
    segments.push({ type: 'ui', block });
    options.onUiBlock?.(block);
  };

  const drain = (isFinal: boolean) => {
    while (buffer.length > 0) {
      if (mode === 'prose') {
        const open = matchFenceOpen(buffer);
        if (open) {
          emitMarkdown(buffer.slice(0, open.index));
          buffer = buffer.slice(open.end);
          mode = open.kind;
          currentCodeLang = open.kind === 'code' ? open.lang : '';
          continue;
        }
        if (isFinal) {
          emitMarkdown(buffer);
          buffer = '';
          break;
        }
        const hold = safePartialFenceLength(buffer);
        const flushEnd = buffer.length - hold;
        if (flushEnd > 0) {
          emitMarkdown(buffer.slice(0, flushEnd));
          buffer = buffer.slice(flushEnd);
        }
        break;
      }

      const close = matchFenceClose(buffer);
      if (close) {
        const payload = buffer.slice(0, close.index);
        const kind = mode;
        const lang = currentCodeLang;
        buffer = buffer.slice(close.end);
        mode = 'prose';
        currentCodeLang = '';
        if (kind === 'code') finalizeCodeBlock(lang, payload);
        else finalizeBlock(kind, payload, isFinal);
        continue;
      }
      if (isFinal) {
        const payload = buffer;
        const kind = mode;
        const lang = currentCodeLang;
        buffer = '';
        mode = 'prose';
        currentCodeLang = '';
        if (kind === 'code') finalizeCodeBlock(lang, payload);
        else finalizeBlock(kind, payload, true);
        break;
      }
      break;
    }
  };

  return {
    push(chunk: string): void {
      if (!chunk) return;
      buffer += chunk;
      drain(false);
    },

    finish(): IntelligentUiCompileResult {
      drain(true);
      // 合并引用的权威顺序：先 UI 块内 cite，再 walker-meta 补充，统一走 citableTitles
      const citations: Array<{ slug: string; title: string }> = [];
      const seen = new Set<string>();
      const pushCite = (slug: string, title?: string) => {
        const authTitle = options.citableTitles.get(slug);
        if (!authTitle || seen.has(slug)) return;
        seen.add(slug);
        citations.push({ slug, title: authTitle || title || slug });
      };
      for (const block of uiBlocks) {
        for (const cite of collectCitationsFromUiBlock(block)) {
          pushCite(cite.slug, cite.title);
        }
      }
      for (const cite of flattenedCitations) {
        pushCite(cite.slug, cite.title);
      }
      for (const slug of meta.citations ?? []) {
        pushCite(slug);
      }

      const cleanedSegments = segments
        .map((seg) => (seg.type === 'markdown' ? { type: 'markdown' as const, text: seg.text.trim() } : seg))
        .filter((seg) => seg.type === 'ui' || seg.text.length > 0);

      return {
        markdownText: markdownText.replace(/\n{3,}/g, '\n\n').trim(),
        segments: cleanedSegments,
        uiBlocks,
        citations: citations.slice(0, 6),
        meta,
      };
    },
  };
}
