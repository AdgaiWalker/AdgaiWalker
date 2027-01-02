/**
 * Intelligent UI 流式编译器（v1 `walker-ui` + v2 `walker-jsx`）：
 * - 在模型流式输出 Markdown 时识别 ```` ```walker-jsx ````、```` ```walker-ui ```` 与 ```` ```walker-meta ```` 围栏块
 * - 支持任意分片边界（前瞻缓存避免将半截围栏标记泄露给前端）
 * - 服务器分配严格唯一 `block.id`（`iui-1`, `iui-2`, ...）与单调递增 `revision`
 * - `walker-jsx` 在流式中途节流增量编译并实时发射可交互预览；若收尾失败或命中反塑料卡片护栏，
 *   显式发射 `onUiRetract(id)` 撤回预览并展平为干净 Markdown + 引用
 * - `markdownText` 仅保留纯净 Markdown 正文（不含任何围栏原文）
 */
import { isRecord } from './guards.js';
import {
  compileIntelligentJsx,
  flattenDecorativeJsxToMarkdown,
  isDecorativeProseJsxProgram,
} from './intelligent-jsx.js';
import {
  collectCitationsFromUiBlock,
  flattenDecorativeUiBlockToMarkdown,
  isDecorativeProseUiBlock,
  normalizeInlineLatexArrows,
  sanitizeIntelligentUiBlock,
  type IntelligentUiBlock,
  type IntelligentUiBlockV2,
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
  onUiRetract?: (id: string) => void;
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
  { kind: 'jsx' as const, tag: '```walker-jsx' },
  { kind: 'ui' as const, tag: '```walker-ui' },
  { kind: 'meta' as const, tag: '```walker-meta' },
];
const MAX_FENCE_TAG_LEN = Math.max(...FENCE_MARKERS.map((m) => m.tag.length), 18);
const CODE_BLOCK_REDACTED_NOTICE = '\n（站内助手不输出大段源码，仅提供思路与简短命令）\n';
const BLOCKED_CODE_LANG_RE =
  /^(?:python|py|javascript|js|typescript|ts|tsx|jsx|java|go|golang|rust|rs|c|cpp|cc|csharp|cs|php|ruby|rb|sql|html|css|scss|bash|sh|zsh|powershell|yaml|yml|xml|svg)$/i;
const MAX_JSX_STREAM_COMPILES = 40;
const JSX_STREAM_MIN_DELTA_CHARS = 90;

function tryParseJsonWithRecovery(raw: string, allowAutoClose: boolean): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    if (!allowAutoClose) return null;
  }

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

const COMPLETE_LATEX_ARROW_END_RE =
  /\$\s*\\(?:rightarrow|to|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow)\s*\$$/;
const PARTIAL_LATEX_ARROW_RE =
  /\$\s*(?:\\(?:r|ri|rig|righ|right|righta|rightar|rightarr|rightarro|rightarrow|t|to|R|Ri|Rig|Righ|Right|Righta|Rightar|Rightarr|Rightarro|Rightarrow|l|le|lef|left|lefta|leftar|leftarr|leftarro|leftarrow|leftr|leftri|leftrig|leftrigh|leftrightarrow|L|Le|Lef|Left|Lefta|Leftar|Leftarr|Leftarro|Leftarrow|Leftr|Leftri|Leftrig|Leftrigh|Leftrightarrow)?\s*)?$/;

function safePartialFenceLength(buffer: string): number {
  const arrowHold = COMPLETE_LATEX_ARROW_END_RE.test(buffer)
    ? 0
    : (buffer.match(PARTIAL_LATEX_ARROW_RE)?.[0].length ?? 0);
  const maxCheck = Math.min(buffer.length, MAX_FENCE_TAG_LEN + 1);
  for (let len = maxCheck; len >= 1; len -= 1) {
    const suffix = buffer.slice(buffer.length - len);
    const charBefore = buffer.length - len - 1 >= 0 ? buffer[buffer.length - len - 1] : '\n';
    if (charBefore !== '\n') continue;
    if (suffix === '`' || suffix === '``' || (suffix.startsWith('```') && !suffix.includes('\n'))) {
      return Math.max(len, arrowHold);
    }
    for (const marker of FENCE_MARKERS) {
      if (
        marker.tag.startsWith(suffix) ||
        (suffix.startsWith(marker.tag) && /^[\t ]*$/.test(suffix.slice(marker.tag.length)))
      ) {
        return Math.max(len, arrowHold);
      }
    }
  }
  return arrowHold;
}

function matchFenceOpen(
  buffer: string,
): { index: number; end: number; kind: 'jsx' | 'ui' | 'meta' | 'code'; lang: string } | null {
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
  let mode: 'prose' | 'jsx' | 'ui' | 'meta' | 'code' = 'prose';
  let currentCodeLang = '';
  let buffer = '';
  let markdownText = '';
  let uiCounter = 0;
  let activeJsxId: string | null = null;
  let activeJsxRevision = 0;
  let activeJsxCompileCount = 0;
  let activeJsxLastLen = 0;
  let activeJsxLastSig = '';
  let activeJsxPreviewEmitted = false;
  let hadDroppedUiBlock = false;

  const segments: IntakeReplySegment[] = [];
  const uiBlocks: IntelligentUiBlock[] = [];
  const flattenedCitations: Array<{ slug: string; title: string }> = [];
  let meta: IntelligentUiMeta = {};

  const upsertUiSegment = (block: IntelligentUiBlock) => {
    const segIdx = segments.findIndex((s) => s.type === 'ui' && s.block.id === block.id);
    if (segIdx !== -1) {
      segments[segIdx] = { type: 'ui', block };
    } else {
      segments.push({ type: 'ui', block });
    }
    const blockIdx = uiBlocks.findIndex((b) => b.id === block.id);
    if (blockIdx !== -1) {
      uiBlocks[blockIdx] = block;
    } else {
      uiBlocks.push(block);
    }
  };

  const removeUiSegment = (id: string) => {
    const segIdx = segments.findIndex((s) => s.type === 'ui' && s.block.id === id);
    if (segIdx !== -1) segments.splice(segIdx, 1);
    const blockIdx = uiBlocks.findIndex((b) => b.id === id);
    if (blockIdx !== -1) uiBlocks.splice(blockIdx, 1);
  };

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

  const maybeEmitIncrementalJsx = () => {
    if (!activeJsxId) return;
    if (activeJsxCompileCount >= MAX_JSX_STREAM_COMPILES) return;
    if (buffer.length - activeJsxLastLen < JSX_STREAM_MIN_DELTA_CHARS) return;
    if (!buffer.includes('<')) return;
    // 仅在换行、跨过换行或完整标签闭合后尝试重编译，避免高频无效抖动且不受分块边界影响
    const endsWithNewline = /[\r\n]$/.test(buffer);
    const endsWithTagClose = />[ \t]*$/.test(buffer);
    const crossedNewline = buffer.slice(activeJsxLastLen).includes('\n');
    if (!endsWithNewline && !endsWithTagClose && !crossedNewline) return;

    activeJsxLastLen = buffer.length;
    activeJsxCompileCount += 1;
    const compiled = compileIntelligentJsx(buffer, {
      citableTitles: options.citableTitles,
      allowPartial: true,
    });
    if (!compiled) return;
    const sig = JSON.stringify(compiled.program);
    if (sig === activeJsxLastSig) return;
    activeJsxLastSig = sig;
    activeJsxRevision += 1;
    activeJsxPreviewEmitted = true;

    const previewBlock: IntelligentUiBlockV2 = {
      id: activeJsxId,
      version: 2,
      revision: activeJsxRevision,
      streaming: true,
      program: compiled.program,
    };
    upsertUiSegment(previewBlock);
    options.onUiBlock?.(previewBlock);
  };

  const finalizeJsxBlock = (rawPayload: string, _allowAutoClose: boolean) => {
    const id = activeJsxId ?? `iui-${(uiCounter += 1)}`;
    const wasPreviewed = activeJsxPreviewEmitted;
    const nextRevision = activeJsxRevision + 1;

    activeJsxId = null;
    activeJsxRevision = 0;
    activeJsxCompileCount = 0;
    activeJsxLastLen = 0;
    activeJsxLastSig = '';
    activeJsxPreviewEmitted = false;

    // 终态严格编译（绝不将截断修复的半成品提升为 streaming: false 可交互终态块）
    const compiled = compileIntelligentJsx(rawPayload, {
      citableTitles: options.citableTitles,
      allowPartial: false,
    });

    if (!compiled) {
      if (wasPreviewed) {
        removeUiSegment(id);
        options.onUiRetract?.(id);
      }
      hadDroppedUiBlock = true;
      return;
    }

    if (isDecorativeProseJsxProgram(compiled.program)) {
      if (wasPreviewed) {
        removeUiSegment(id);
        options.onUiRetract?.(id);
      }
      flattenedCitations.push(...compiled.citations);
      const md = flattenDecorativeJsxToMarkdown(compiled.program);
      hadDroppedUiBlock = true;
      if (md) emitMarkdown(md);
      return;
    }

    const finalBlock: IntelligentUiBlockV2 = {
      id,
      version: 2,
      revision: nextRevision,
      streaming: false,
      program: compiled.program,
    };
    upsertUiSegment(finalBlock);
    options.onUiBlock?.(finalBlock);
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
    // 服务器始终分配唯一 block.id，防止模型重复填写同一 ID 造成状态覆盖或冲突
    const serverBlockId = `iui-${uiCounter}`;
    const block = sanitizeIntelligentUiBlock(parsed, {
      citableTitles: options.citableTitles,
      fallbackId: serverBlockId,
    });
    if (!block) {
      hadDroppedUiBlock = true;
      return;
    }
    const uniqueBlock = { ...block, id: serverBlockId };
    if (isDecorativeProseUiBlock(uniqueBlock)) {
      flattenedCitations.push(...collectCitationsFromUiBlock(uniqueBlock));
      const md = flattenDecorativeUiBlockToMarkdown(uniqueBlock);
      hadDroppedUiBlock = true;
      if (md) emitMarkdown(md);
      return;
    }
    upsertUiSegment(uniqueBlock);
    options.onUiBlock?.(uniqueBlock);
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
          if (open.kind === 'jsx') {
            uiCounter += 1;
            activeJsxId = `iui-${uiCounter}`;
            activeJsxRevision = 0;
            activeJsxCompileCount = 0;
            activeJsxLastLen = 0;
            activeJsxLastSig = '';
            activeJsxPreviewEmitted = false;
          }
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
        else if (kind === 'jsx') finalizeJsxBlock(payload, isFinal);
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
        else if (kind === 'jsx') finalizeJsxBlock(payload, true);
        else finalizeBlock(kind, payload, true);
        break;
      }
      if (mode === 'jsx') {
        maybeEmitIncrementalJsx();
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
