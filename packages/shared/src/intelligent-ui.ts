/**
 * Intelligent UI 声明式原语契约与安全校验（参考 OpenAI Intelligent UI 架构）。
 *
 * 22 个暖纸设计系统原语（零任意 HTML / eval / SVG），包含 5 个高体感理解型原语：
 * - diagram（可点击分层/流程/闭环图）、calculator（预算滑块与配件实时计算器）、
 *   compare（带强度条的高亮对比矩阵）、steps（编号步骤导览）、bars（横向对比柱图）
 * - 局部响应状态（`initialState` + `when` 条件显隐 + `{{key}}` 模板插值）
 * - 服务端 fail-closed 消毒（核验 citableTitles、拦截危险协议、限制树深度与节点数）
 * - 流式渲染期间的稳定 `block.id` 状态保持
 */
import { isRecord } from './guards.js';
import {
  collectCitationsFromJsxProgram,
  type IntelligentJsxProgram,
} from './intelligent-jsx.js';

export type UiPrimitiveValue = string | number | boolean;
export type UiStateValue = UiPrimitiveValue | string[];
export type UiState = Record<string, UiStateValue>;

export interface UiCondition {
  key: string;
  eq?: UiPrimitiveValue;
  neq?: UiPrimitiveValue;
  in?: UiPrimitiveValue[];
  truthy?: boolean;
}

export type UiAction =
  | { kind: 'ask'; prompt: string }
  | { kind: 'setState'; key: string; value: UiPrimitiveValue }
  | { kind: 'copy'; text: string }
  | { kind: 'openPost'; slug: string; title?: string }
  | { kind: 'openUrl'; url: string };

interface UiBaseNode {
  when?: UiCondition;
}

export type UiNode =
  // Layout (6)
  | (UiBaseNode & { type: 'stack'; gap?: 'sm' | 'md' | 'lg'; children: UiNode[] })
  | (UiBaseNode & { type: 'grid'; cols?: 2 | 3; children: UiNode[] })
  | (UiBaseNode & { type: 'card'; title?: string; tone?: 'paper' | 'sheet' | 'accent'; children: UiNode[] })
  | (UiBaseNode & {
      type: 'section';
      title: string;
      subtitle?: string;
      collapsible?: boolean;
      defaultOpen?: boolean;
      children: UiNode[];
    })
  | (UiBaseNode & {
      type: 'tabs';
      stateKey?: string;
      defaultTab?: string;
      tabs: Array<{ id: string; label: string; children: UiNode[] }>;
    })
  | (UiBaseNode & { type: 'divider' })
  // Display (6)
  | (UiBaseNode & { type: 'heading'; text: string; level?: 2 | 3 | 4 })
  | (UiBaseNode & { type: 'text'; text: string; tone?: 'default' | 'muted' | 'accent' })
  | (UiBaseNode & { type: 'badge'; text: string; tone?: 'neutral' | 'accent' | 'ok' | 'warn' })
  | (UiBaseNode & { type: 'stat'; label: string; value: string; note?: string })
  | (UiBaseNode & { type: 'table'; columns: string[]; rows: string[][]; caption?: string })
  | (UiBaseNode & { type: 'cite'; slug: string; title?: string; note?: string })
  // Interactive (5)
  | (UiBaseNode & { type: 'copy'; label?: string; text: string })
  | (UiBaseNode & {
      type: 'choice';
      stateKey: string;
      label?: string;
      options: Array<{ value: string; label: string; hint?: string }>;
      allowMultiple?: boolean;
    })
  | (UiBaseNode & { type: 'toggle'; stateKey: string; label: string; defaultValue?: boolean; hint?: string })
  | (UiBaseNode & {
      type: 'checklist';
      stateKey?: string;
      title?: string;
      items: Array<{ id: string; label: string; detail?: string; helpPrompt?: string }>;
    })
  | (UiBaseNode & {
      type: 'button';
      label: string;
      variant?: 'primary' | 'secondary' | 'quiet';
      action: UiAction;
    })
  // Comprehension-first visual / interactive primitives (5)
  | (UiBaseNode & {
      type: 'diagram';
      layout: 'layers' | 'flow' | 'cycle';
      title?: string;
      caption?: string;
      nodes: Array<{
        id: string;
        label: string;
        sublabel?: string;
        detail: string;
        badge?: string;
        slug?: string;
        title?: string;
        url?: string;
        askPrompt?: string;
      }>;
      edges?: Array<{ from: string; to: string; label?: string }>;
    })
  | (UiBaseNode & {
      type: 'calculator';
      title?: string;
      unit?: string;
      budget: {
        label: string;
        min: number;
        max: number;
        step?: number;
        defaultValue: number;
      };
      items: Array<{
        id: string;
        label: string;
        price: number;
        note?: string;
        category?: string;
        defaultSelected?: boolean;
        slug?: string;
        title?: string;
      }>;
      presets?: Array<{
        label: string;
        budget: number;
        selected: string[];
      }>;
    })
  | (UiBaseNode & {
      type: 'compare';
      title?: string;
      caption?: string;
      options: Array<{
        id: string;
        name: string;
        tagline?: string;
        badge?: string;
        slug?: string;
        title?: string;
      }>;
      criteria: Array<{
        label: string;
        values: Array<{
          text: string;
          score?: number;
          highlight?: boolean;
        }>;
      }>;
    })
  | (UiBaseNode & {
      type: 'steps';
      title?: string;
      steps: Array<{
        id: string;
        title: string;
        summary: string;
        detail?: string;
        command?: string;
        pitfall?: string;
        slug?: string;
        titleRef?: string;
        helpPrompt?: string;
      }>;
    })
  | (UiBaseNode & {
      type: 'bars';
      title?: string;
      subtitle?: string;
      unit?: string;
      items: Array<{
        label: string;
        value: number;
        displayValue?: string;
        note?: string;
        tone?: 'default' | 'accent' | 'ok' | 'warn';
      }>;
    });

export interface IntelligentUiBlockV1 {
  id: string;
  version: 1;
  title?: string;
  initialState?: UiState;
  root: UiNode;
}

export interface IntelligentUiBlockV2 {
  id: string;
  version: 2;
  revision: number;
  streaming?: boolean;
  title?: string;
  program: IntelligentJsxProgram;
}

export type IntelligentUiBlock = IntelligentUiBlockV1 | IntelligentUiBlockV2;

export type IntakeReplySegment =
  | { type: 'markdown'; text: string }
  | { type: 'ui'; block: IntelligentUiBlock };

export interface IntakeToolTraceItem {
  id?: string;
  tool: string;
  label: string;
  status: 'running' | 'ok' | 'error';
  detail?: string;
}

export interface SanitizeUiOptions {
  /** 允许引用的文章 slug -> 权威标题（来自已核验公开快照） */
  citableTitles: ReadonlyMap<string, string>;
  /** 可选固定块 ID（缺省使用 block.id 或 fallbackId） */
  fallbackId?: string;
  maxDepth?: number;
  maxNodes?: number;
}

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_NODES = 80;
const MAX_STATE_KEYS = 20;
const MAX_STRING_LEN = 1_200;
const MAX_ID_LEN = 64;
const SAFE_KEY_RE = /^[a-zA-Z0-9_.-]{1,48}$/;
const UNSAFE_HTML_RE = /<\s*(?:script|svg|iframe|object|embed|style|link|meta)\b/i;

const INLINE_LATEX_ARROW_RE = /\$\s*\\(rightarrow|to|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow)\s*\$/g;
const LATEX_ARROW_MAP: Readonly<Record<string, string>> = {
  rightarrow: '→',
  to: '→',
  Rightarrow: '⇒',
  leftarrow: '←',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
};

/** 将模型偶尔吐出的行内 LaTeX 箭头（如 `$\rightarrow$`）归一化为纯文本 Unicode 箭头。 */
export function normalizeInlineLatexArrows(text: string): string {
  if (!text.includes('$\\') && !text.includes('$ \\')) return text;
  return text.replace(INLINE_LATEX_ARROW_RE, (_match, name: string) => LATEX_ARROW_MAP[name] ?? '→');
}

function sanitizeText(raw: unknown, maxLen = MAX_STRING_LEN): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = normalizeInlineLatexArrows(raw.trim());
  if (!cleaned) return null;
  if (UNSAFE_HTML_RE.test(cleaned)) return null;
  if (/(?:javascript|vbscript|data):/i.test(cleaned)) return null;
  return cleaned.slice(0, maxLen);
}

function sanitizeKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SAFE_KEY_RE.test(trimmed) ? trimmed : null;
}

function sanitizePrimitive(raw: unknown): UiPrimitiveValue | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const cleaned = sanitizeText(raw, 200);
    return cleaned ?? undefined;
  }
  return undefined;
}

function sanitizeSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_HTML_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeCondition(raw: unknown): UiCondition | undefined {
  if (!isRecord(raw)) return undefined;
  const key = sanitizeKey(raw.key);
  if (!key) return undefined;
  const cond: UiCondition = { key };
  const eq = sanitizePrimitive(raw.eq);
  if (eq !== undefined) cond.eq = eq;
  const neq = sanitizePrimitive(raw.neq);
  if (neq !== undefined) cond.neq = neq;
  if (Array.isArray(raw.in)) {
    const list = raw.in
      .map(sanitizePrimitive)
      .filter((v): v is UiPrimitiveValue => v !== undefined)
      .slice(0, 12);
    if (list.length > 0) cond.in = list;
  }
  if (typeof raw.truthy === 'boolean') cond.truthy = raw.truthy;
  if (
    cond.eq === undefined &&
    cond.neq === undefined &&
    cond.in === undefined &&
    cond.truthy === undefined
  ) {
    return undefined;
  }
  return cond;
}

function sanitizeState(raw: unknown): UiState | undefined {
  if (!isRecord(raw)) return undefined;
  const state: UiState = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (count >= MAX_STATE_KEYS) break;
    const key = sanitizeKey(rawKey);
    if (!key) continue;
    if (Array.isArray(rawVal)) {
      const items = rawVal
        .map((entry) => sanitizeText(entry, 120))
        .filter((v): v is string => v !== null)
        .slice(0, 24);
      state[key] = items;
      count += 1;
      continue;
    }
    const prim = sanitizePrimitive(rawVal);
    if (prim !== undefined) {
      state[key] = prim;
      count += 1;
    }
  }
  return count > 0 ? state : undefined;
}

function sanitizeAction(
  raw: unknown,
  citableTitles: ReadonlyMap<string, string>,
): UiAction | null {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return null;
  if (raw.kind === 'ask') {
    const prompt = sanitizeText(raw.prompt, 240);
    return prompt ? { kind: 'ask', prompt } : null;
  }
  if (raw.kind === 'setState') {
    const key = sanitizeKey(raw.key);
    const value = sanitizePrimitive(raw.value);
    return key && value !== undefined ? { kind: 'setState', key, value } : null;
  }
  if (raw.kind === 'copy') {
    const text = sanitizeText(raw.text, 400);
    return text ? { kind: 'copy', text } : null;
  }
  if (raw.kind === 'openPost') {
    const slug = typeof raw.slug === 'string' ? raw.slug.trim() : '';
    const authTitle = citableTitles.get(slug);
    if (!authTitle) return null;
    return { kind: 'openPost', slug, title: authTitle };
  }
  if (raw.kind === 'openUrl') {
    const url = sanitizeSafeHttpUrl(raw.url);
    return url ? { kind: 'openUrl', url } : null;
  }
  return null;
}

export function sanitizeIntelligentUiBlock(
  raw: unknown,
  options: SanitizeUiOptions,
): IntelligentUiBlockV1 | null {
  if (!isRecord(raw)) return null;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  let nodeCount = 0;

  const sanitizeChildren = (rawChildren: unknown, depth: number): UiNode[] => {
    if (!Array.isArray(rawChildren) || depth >= maxDepth) return [];
    const out: UiNode[] = [];
    for (const child of rawChildren) {
      if (nodeCount >= maxNodes) break;
      const node = sanitizeNode(child, depth + 1);
      if (node) out.push(node);
    }
    return out;
  };

  const sanitizeNode = (input: unknown, depth: number): UiNode | null => {
    if (!isRecord(input) || typeof input.type !== 'string') return null;
    if (depth > maxDepth || nodeCount >= maxNodes) return null;
    nodeCount += 1;

    const when = sanitizeCondition(input.when);
    const withWhen = <T extends UiNode>(node: T): T => (when ? { ...node, when } : node);

    switch (input.type) {
      case 'stack': {
        const children = sanitizeChildren(input.children, depth);
        if (children.length === 0) return null;
        const gap = input.gap === 'sm' || input.gap === 'md' || input.gap === 'lg' ? input.gap : undefined;
        return withWhen({ type: 'stack', ...(gap ? { gap } : {}), children });
      }
      case 'grid': {
        const children = sanitizeChildren(input.children, depth);
        if (children.length === 0) return null;
        const cols = input.cols === 2 || input.cols === 3 ? input.cols : undefined;
        return withWhen({ type: 'grid', ...(cols ? { cols } : {}), children });
      }
      case 'card': {
        const children = sanitizeChildren(input.children, depth);
        const title = sanitizeText(input.title, 120) ?? undefined;
        if (children.length === 0 && !title) return null;
        const tone =
          input.tone === 'paper' || input.tone === 'sheet' || input.tone === 'accent'
            ? input.tone
            : undefined;
        return withWhen({
          type: 'card',
          ...(title ? { title } : {}),
          ...(tone ? { tone } : {}),
          children,
        });
      }
      case 'section': {
        const title = sanitizeText(input.title, 120);
        const children = sanitizeChildren(input.children, depth);
        if (!title || children.length === 0) return null;
        const subtitle = sanitizeText(input.subtitle, 200) ?? undefined;
        const collapsible = typeof input.collapsible === 'boolean' ? input.collapsible : undefined;
        const defaultOpen = typeof input.defaultOpen === 'boolean' ? input.defaultOpen : undefined;
        return withWhen({
          type: 'section',
          title,
          ...(subtitle ? { subtitle } : {}),
          ...(collapsible !== undefined ? { collapsible } : {}),
          ...(defaultOpen !== undefined ? { defaultOpen } : {}),
          children,
        });
      }
      case 'tabs': {
        if (!Array.isArray(input.tabs)) return null;
        const tabs: Array<{ id: string; label: string; children: UiNode[] }> = [];
        const seenIds = new Set<string>();
        for (const tab of input.tabs.slice(0, 6)) {
          if (!isRecord(tab)) continue;
          const id = sanitizeKey(tab.id);
          const label = sanitizeText(tab.label, 48);
          if (!id || !label || seenIds.has(id)) continue;
          const children = sanitizeChildren(tab.children, depth);
          if (children.length === 0) continue;
          seenIds.add(id);
          tabs.push({ id, label, children });
        }
        if (tabs.length === 0) return null;
        const stateKey = sanitizeKey(input.stateKey) ?? undefined;
        const defaultTab =
          typeof input.defaultTab === 'string' && seenIds.has(input.defaultTab)
            ? input.defaultTab
            : tabs[0]!.id;
        return withWhen({
          type: 'tabs',
          ...(stateKey ? { stateKey } : {}),
          defaultTab,
          tabs,
        });
      }
      case 'divider':
        return withWhen({ type: 'divider' });

      case 'heading': {
        const text = sanitizeText(input.text, 160);
        if (!text) return null;
        const level = input.level === 2 || input.level === 3 || input.level === 4 ? input.level : undefined;
        return withWhen({ type: 'heading', text, ...(level ? { level } : {}) });
      }
      case 'text': {
        const text = sanitizeText(input.text, 800);
        if (!text) return null;
        const tone =
          input.tone === 'default' || input.tone === 'muted' || input.tone === 'accent'
            ? input.tone
            : undefined;
        return withWhen({ type: 'text', text, ...(tone ? { tone } : {}) });
      }
      case 'badge': {
        const text = sanitizeText(input.text, 48);
        if (!text) return null;
        const tone =
          input.tone === 'neutral' || input.tone === 'accent' || input.tone === 'ok' || input.tone === 'warn'
            ? input.tone
            : undefined;
        return withWhen({ type: 'badge', text, ...(tone ? { tone } : {}) });
      }
      case 'stat': {
        const label = sanitizeText(input.label, 64);
        const value = sanitizeText(input.value, 64);
        if (!label || !value) return null;
        const note = sanitizeText(input.note, 160) ?? undefined;
        return withWhen({ type: 'stat', label, value, ...(note ? { note } : {}) });
      }
      case 'table': {
        if (!Array.isArray(input.columns) || !Array.isArray(input.rows)) return null;
        const columns = input.columns
          .map((col) => sanitizeText(col, 64))
          .filter((col): col is string => col !== null)
          .slice(0, 6);
        if (columns.length === 0) return null;
        const rows = input.rows
          .slice(0, 20)
          .filter((row): row is unknown[] => Array.isArray(row))
          .map((row) =>
            columns.map((_, idx) => {
              const cell = row[idx];
              if (cell === null || cell === undefined) return '';
              return sanitizeText(String(cell), 200) ?? '';
            }),
          )
          .filter((row) => row.some((cell) => cell.length > 0));
        if (rows.length === 0) return null;
        const caption = sanitizeText(input.caption, 140) ?? undefined;
        return withWhen({
          type: 'table',
          columns,
          rows,
          ...(caption ? { caption } : {}),
        });
      }
      case 'cite': {
        const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
        const authTitle = options.citableTitles.get(slug);
        if (!authTitle) return null;
        const note = sanitizeText(input.note, 200) ?? undefined;
        return withWhen({ type: 'cite', slug, title: authTitle, ...(note ? { note } : {}) });
      }

      case 'copy': {
        const text = sanitizeText(input.text, 400);
        if (!text) return null;
        const label = sanitizeText(input.label, 80) ?? undefined;
        return withWhen({ type: 'copy', ...(label ? { label } : {}), text });
      }
      case 'choice': {
        const stateKey = sanitizeKey(input.stateKey);
        if (!stateKey || !Array.isArray(input.options)) return null;
        const optionsList: Array<{ value: string; label: string; hint?: string }> = [];
        const seenValues = new Set<string>();
        for (const opt of input.options.slice(0, 8)) {
          if (!isRecord(opt)) continue;
          const value = sanitizeText(opt.value, 64);
          const label = sanitizeText(opt.label, 80);
          if (!value || !label || seenValues.has(value)) continue;
          seenValues.add(value);
          const hint = sanitizeText(opt.hint, 140) ?? undefined;
          optionsList.push({ value, label, ...(hint ? { hint } : {}) });
        }
        if (optionsList.length === 0) return null;
        const label = sanitizeText(input.label, 120) ?? undefined;
        const allowMultiple = typeof input.allowMultiple === 'boolean' ? input.allowMultiple : undefined;
        return withWhen({
          type: 'choice',
          stateKey,
          ...(label ? { label } : {}),
          options: optionsList,
          ...(allowMultiple !== undefined ? { allowMultiple } : {}),
        });
      }
      case 'toggle': {
        const stateKey = sanitizeKey(input.stateKey);
        const label = sanitizeText(input.label, 120);
        if (!stateKey || !label) return null;
        const defaultValue = typeof input.defaultValue === 'boolean' ? input.defaultValue : undefined;
        const hint = sanitizeText(input.hint, 160) ?? undefined;
        return withWhen({
          type: 'toggle',
          stateKey,
          label,
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          ...(hint ? { hint } : {}),
        });
      }
      case 'checklist': {
        if (!Array.isArray(input.items)) return null;
        const items: Array<{ id: string; label: string; detail?: string; helpPrompt?: string }> = [];
        const seenIds = new Set<string>();
        for (const item of input.items.slice(0, 16)) {
          if (!isRecord(item)) continue;
          const id = sanitizeKey(item.id) ?? `item-${items.length + 1}`;
          if (seenIds.has(id)) continue;
          const label = sanitizeText(item.label, 160);
          if (!label) continue;
          seenIds.add(id);
          const detail = sanitizeText(item.detail, 260) ?? undefined;
          const helpPrompt = sanitizeText(item.helpPrompt, 200) ?? undefined;
          items.push({
            id,
            label,
            ...(detail ? { detail } : {}),
            ...(helpPrompt ? { helpPrompt } : {}),
          });
        }
        if (items.length === 0) return null;
        const stateKey = sanitizeKey(input.stateKey) ?? undefined;
        const title = sanitizeText(input.title, 120) ?? undefined;
        return withWhen({
          type: 'checklist',
          ...(stateKey ? { stateKey } : {}),
          ...(title ? { title } : {}),
          items,
        });
      }
      case 'button': {
        const label = sanitizeText(input.label, 64);
        const action = sanitizeAction(input.action, options.citableTitles);
        if (!label || !action) return null;
        const variant =
          input.variant === 'primary' || input.variant === 'secondary' || input.variant === 'quiet'
            ? input.variant
            : undefined;
        return withWhen({
          type: 'button',
          label,
          ...(variant ? { variant } : {}),
          action,
        });
      }
      case 'diagram': {
        if (!Array.isArray(input.nodes)) return null;
        const layout =
          input.layout === 'layers' || input.layout === 'flow' || input.layout === 'cycle'
            ? input.layout
            : 'flow';
        const nodes: Extract<UiNode, { type: 'diagram' }>['nodes'] = [];
        const seenIds = new Set<string>();
        for (const rawNode of input.nodes.slice(0, 8)) {
          if (!isRecord(rawNode)) continue;
          const id = sanitizeKey(rawNode.id) ?? `n-${nodes.length + 1}`;
          if (seenIds.has(id)) continue;
          const label = sanitizeText(rawNode.label, 64);
          const detail = sanitizeText(rawNode.detail, 400);
          if (!label || !detail) continue;
          seenIds.add(id);
          const sublabel = sanitizeText(rawNode.sublabel, 80) ?? undefined;
          const badge = sanitizeText(rawNode.badge, 32) ?? undefined;
          const askPrompt = sanitizeText(rawNode.askPrompt, 180) ?? undefined;
          const rawSlug = typeof rawNode.slug === 'string' ? rawNode.slug.trim() : '';
          const authTitle = rawSlug ? options.citableTitles.get(rawSlug) : undefined;
          const url = sanitizeSafeHttpUrl(rawNode.url) ?? undefined;
          nodes.push({
            id,
            label,
            detail,
            ...(sublabel ? { sublabel } : {}),
            ...(badge ? { badge } : {}),
            ...(authTitle ? { slug: rawSlug, title: authTitle } : {}),
            ...(url ? { url } : {}),
            ...(askPrompt ? { askPrompt } : {}),
          });
        }
        if (nodes.length < 2) return null;
        const edges: NonNullable<Extract<UiNode, { type: 'diagram' }>['edges']> = [];
        if (Array.isArray(input.edges)) {
          for (const rawEdge of input.edges.slice(0, 12)) {
            if (!isRecord(rawEdge)) continue;
            const from = sanitizeKey(rawEdge.from);
            const to = sanitizeKey(rawEdge.to);
            if (!from || !to || !seenIds.has(from) || !seenIds.has(to) || from === to) continue;
            const label = sanitizeText(rawEdge.label, 48) ?? undefined;
            edges.push({ from, to, ...(label ? { label } : {}) });
          }
        }
        const title = sanitizeText(input.title, 120) ?? undefined;
        const caption = sanitizeText(input.caption, 200) ?? undefined;
        return withWhen({
          type: 'diagram',
          layout,
          ...(title ? { title } : {}),
          ...(caption ? { caption } : {}),
          nodes,
          ...(edges.length > 0 ? { edges } : {}),
        });
      }
      case 'calculator': {
        if (!isRecord(input.budget) || !Array.isArray(input.items)) return null;
        const rawMin = Number(input.budget.min);
        const rawMax = Number(input.budget.max);
        if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax) || rawMin < 0 || rawMax <= rawMin) {
          return null;
        }
        const min = Math.round(rawMin);
        const max = Math.round(rawMax);
        const rawStep = Number(input.budget.step);
        const defaultStep = max - min >= 2000 ? 100 : max - min >= 400 ? 50 : 10;
        const step = Number.isFinite(rawStep) && rawStep > 0 ? Math.min(rawStep, max - min) : defaultStep;
        const rawDef = Number(input.budget.defaultValue);
        const defaultValue = Number.isFinite(rawDef)
          ? Math.max(min, Math.min(max, Math.round(rawDef)))
          : Math.round((min + max) / 2);
        const budgetLabel = sanitizeText(input.budget.label, 64) ?? '预算上限';

        const items: Extract<UiNode, { type: 'calculator' }>['items'] = [];
        const seenIds = new Set<string>();
        for (const rawItem of input.items.slice(0, 12)) {
          if (!isRecord(rawItem)) continue;
          const id = sanitizeKey(rawItem.id) ?? `item-${items.length + 1}`;
          if (seenIds.has(id)) continue;
          const label = sanitizeText(rawItem.label, 80);
          const price = Number(rawItem.price);
          if (!label || !Number.isFinite(price) || price < 0) continue;
          seenIds.add(id);
          const note = sanitizeText(rawItem.note, 140) ?? undefined;
          const category = sanitizeText(rawItem.category, 32) ?? undefined;
          const defaultSelected = rawItem.defaultSelected === true ? true : undefined;
          const rawSlug = typeof rawItem.slug === 'string' ? rawItem.slug.trim() : '';
          const authTitle = rawSlug ? options.citableTitles.get(rawSlug) : undefined;
          items.push({
            id,
            label,
            price: Math.round(price),
            ...(note ? { note } : {}),
            ...(category ? { category } : {}),
            ...(defaultSelected ? { defaultSelected } : {}),
            ...(authTitle ? { slug: rawSlug, title: authTitle } : {}),
          });
        }
        if (items.length < 2) return null;

        const presets: NonNullable<Extract<UiNode, { type: 'calculator' }>['presets']> = [];
        if (Array.isArray(input.presets)) {
          for (const rawPreset of input.presets.slice(0, 4)) {
            if (!isRecord(rawPreset)) continue;
            const label = sanitizeText(rawPreset.label, 48);
            const rawBudget = Number(rawPreset.budget);
            if (!label || !Number.isFinite(rawBudget)) continue;
            const selected = Array.isArray(rawPreset.selected)
              ? rawPreset.selected
                  .map((v) => sanitizeKey(v))
                  .filter((v): v is string => v !== null && seenIds.has(v))
              : [];
            presets.push({
              label,
              budget: Math.max(min, Math.min(max, Math.round(rawBudget))),
              selected,
            });
          }
        }
        const title = sanitizeText(input.title, 120) ?? undefined;
        const unit = sanitizeText(input.unit, 16) ?? '¥';
        return withWhen({
          type: 'calculator',
          ...(title ? { title } : {}),
          unit,
          budget: { label: budgetLabel, min, max, step, defaultValue },
          items,
          ...(presets.length > 0 ? { presets } : {}),
        });
      }
      case 'compare': {
        if (!Array.isArray(input.options) || !Array.isArray(input.criteria)) return null;
        const compOptions: Extract<UiNode, { type: 'compare' }>['options'] = [];
        const seenIds = new Set<string>();
        for (const rawOpt of input.options.slice(0, 4)) {
          if (!isRecord(rawOpt)) continue;
          const id = sanitizeKey(rawOpt.id) ?? `opt-${compOptions.length + 1}`;
          if (seenIds.has(id)) continue;
          const name = sanitizeText(rawOpt.name, 64);
          if (!name) continue;
          seenIds.add(id);
          const tagline = sanitizeText(rawOpt.tagline, 100) ?? undefined;
          const badge = sanitizeText(rawOpt.badge, 32) ?? undefined;
          const rawSlug = typeof rawOpt.slug === 'string' ? rawOpt.slug.trim() : '';
          const authTitle = rawSlug ? options.citableTitles.get(rawSlug) : undefined;
          compOptions.push({
            id,
            name,
            ...(tagline ? { tagline } : {}),
            ...(badge ? { badge } : {}),
            ...(authTitle ? { slug: rawSlug, title: authTitle } : {}),
          });
        }
        if (compOptions.length < 2) return null;
        const criteria: Extract<UiNode, { type: 'compare' }>['criteria'] = [];
        for (const rawCrit of input.criteria.slice(0, 8)) {
          if (!isRecord(rawCrit) || !Array.isArray(rawCrit.values)) continue;
          const rawValues = rawCrit.values;
          const label = sanitizeText(rawCrit.label, 64);
          if (!label) continue;
          const values = compOptions.map((_, idx) => {
            const rawVal = rawValues[idx];
            if (typeof rawVal === 'string') {
              return { text: sanitizeText(rawVal, 160) ?? '—' };
            }
            if (isRecord(rawVal)) {
              const text = sanitizeText(rawVal.text, 160) ?? '—';
              const rawScore = Number(rawVal.score);
              const score =
                Number.isFinite(rawScore) && rawScore >= 1
                  ? Math.max(1, Math.min(5, Math.round(rawScore)))
                  : undefined;
              const highlight = rawVal.highlight === true ? true : undefined;
              return {
                text,
                ...(score !== undefined ? { score } : {}),
                ...(highlight ? { highlight } : {}),
              };
            }
            return { text: '—' };
          });
          criteria.push({ label, values });
        }
        if (criteria.length === 0) return null;
        const title = sanitizeText(input.title, 120) ?? undefined;
        const caption = sanitizeText(input.caption, 180) ?? undefined;
        return withWhen({
          type: 'compare',
          ...(title ? { title } : {}),
          ...(caption ? { caption } : {}),
          options: compOptions,
          criteria,
        });
      }
      case 'steps': {
        if (!Array.isArray(input.steps)) return null;
        const steps: Extract<UiNode, { type: 'steps' }>['steps'] = [];
        const seenIds = new Set<string>();
        for (const rawStep of input.steps.slice(0, 7)) {
          if (!isRecord(rawStep)) continue;
          const id = sanitizeKey(rawStep.id) ?? `step-${steps.length + 1}`;
          if (seenIds.has(id)) continue;
          const stepTitle = sanitizeText(rawStep.title, 80);
          const summary = sanitizeText(rawStep.summary, 220);
          if (!stepTitle || !summary) continue;
          seenIds.add(id);
          const detail = sanitizeText(rawStep.detail, 400) ?? undefined;
          const command = sanitizeText(rawStep.command, 400) ?? undefined;
          const pitfall = sanitizeText(rawStep.pitfall, 220) ?? undefined;
          const helpPrompt = sanitizeText(rawStep.helpPrompt, 180) ?? undefined;
          const rawSlug = typeof rawStep.slug === 'string' ? rawStep.slug.trim() : '';
          const authTitle = rawSlug ? options.citableTitles.get(rawSlug) : undefined;
          steps.push({
            id,
            title: stepTitle,
            summary,
            ...(detail ? { detail } : {}),
            ...(command ? { command } : {}),
            ...(pitfall ? { pitfall } : {}),
            ...(authTitle ? { slug: rawSlug, titleRef: authTitle } : {}),
            ...(helpPrompt ? { helpPrompt } : {}),
          });
        }
        if (steps.length < 2) return null;
        const title = sanitizeText(input.title, 120) ?? undefined;
        return withWhen({
          type: 'steps',
          ...(title ? { title } : {}),
          steps,
        });
      }
      case 'bars': {
        if (!Array.isArray(input.items)) return null;
        const items: Extract<UiNode, { type: 'bars' }>['items'] = [];
        for (const rawItem of input.items.slice(0, 8)) {
          if (!isRecord(rawItem)) continue;
          const label = sanitizeText(rawItem.label, 64);
          const value = Number(rawItem.value);
          if (!label || !Number.isFinite(value) || value < 0) continue;
          const displayValue = sanitizeText(rawItem.displayValue, 40) ?? undefined;
          const note = sanitizeText(rawItem.note, 140) ?? undefined;
          const tone =
            rawItem.tone === 'default' ||
            rawItem.tone === 'accent' ||
            rawItem.tone === 'ok' ||
            rawItem.tone === 'warn'
              ? rawItem.tone
              : undefined;
          items.push({
            label,
            value,
            ...(displayValue ? { displayValue } : {}),
            ...(note ? { note } : {}),
            ...(tone ? { tone } : {}),
          });
        }
        if (items.length < 2) return null;
        const title = sanitizeText(input.title, 120) ?? undefined;
        const subtitle = sanitizeText(input.subtitle, 180) ?? undefined;
        const unit = sanitizeText(input.unit, 16) ?? undefined;
        return withWhen({
          type: 'bars',
          ...(title ? { title } : {}),
          ...(subtitle ? { subtitle } : {}),
          ...(unit ? { unit } : {}),
          items,
        });
      }
      default:
        return null;
    }
  };

  const rootCandidate = isRecord(raw.root) ? raw.root : isRecord(raw) && typeof raw.type === 'string' ? raw : null;
  if (!rootCandidate) return null;
  const root = sanitizeNode(rootCandidate, 0);
  if (!root) return null;

  const rawId = typeof raw.id === 'string' ? raw.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
  const id = (rawId || options.fallbackId || 'ui-block').slice(0, MAX_ID_LEN);
  const title = sanitizeText(raw.title, 120) ?? undefined;
  const initialState = sanitizeState(raw.initialState);

  return {
    id,
    version: 1,
    ...(title ? { title } : {}),
    ...(initialState ? { initialState } : {}),
    root,
  };
}

export function evaluateUiCondition(cond: UiCondition | undefined, state: UiState): boolean {
  if (!cond) return true;
  const actual = state[cond.key];
  if (cond.eq !== undefined) {
    if (Array.isArray(actual)) {
      if (!actual.includes(String(cond.eq))) return false;
    } else if (actual !== cond.eq) {
      return false;
    }
  }
  if (cond.neq !== undefined) {
    if (Array.isArray(actual)) {
      if (actual.includes(String(cond.neq))) return false;
    } else if (actual === cond.neq) {
      return false;
    }
  }
  if (cond.in !== undefined) {
    if (Array.isArray(actual)) {
      if (!cond.in.some((v) => actual.includes(String(v)))) return false;
    } else if (!cond.in.includes(actual as UiPrimitiveValue)) {
      return false;
    }
  }
  if (cond.truthy !== undefined) {
    const isTruthy = Array.isArray(actual) ? actual.length > 0 : Boolean(actual);
    if (isTruthy !== cond.truthy) return false;
  }
  return true;
}

export function interpolateUiText(text: string, state: UiState): string {
  if (!text.includes('{{')) return text;
  return text.replace(/\{\{\s*([a-zA-Z0-9_.-]{1,48})\s*\}\}/g, (_, key: string) => {
    const value = state[key];
    if (value === undefined || value === null) return '';
    if (Array.isArray(value)) return value.join('、');
    return String(value);
  });
}

export function collectCitationsFromUiBlock(
  block: IntelligentUiBlock,
): Array<{ slug: string; title: string }> {
  if (block.version === 2) {
    return collectCitationsFromJsxProgram(block.program);
  }
  const seen = new Set<string>();
  const out: Array<{ slug: string; title: string }> = [];
  const push = (slug: string, title?: string) => {
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    out.push({ slug, title: title || slug });
  };
  const walk = (node: UiNode) => {
    if (node.type === 'cite') {
      push(node.slug, node.title);
      return;
    }
    if (node.type === 'button' && node.action.kind === 'openPost') {
      push(node.action.slug, node.action.title);
      return;
    }
    if (node.type === 'diagram') {
      for (const item of node.nodes) {
        if (item.slug) push(item.slug, item.title);
      }
      return;
    }
    if (node.type === 'calculator') {
      for (const item of node.items) {
        if (item.slug) push(item.slug, item.title);
      }
      return;
    }
    if (node.type === 'compare') {
      for (const opt of node.options) {
        if (opt.slug) push(opt.slug, opt.title);
      }
      return;
    }
    if (node.type === 'steps') {
      for (const step of node.steps) {
        if (step.slug) push(step.slug, step.titleRef);
      }
      return;
    }
    if (node.type === 'stack' || node.type === 'grid' || node.type === 'card' || node.type === 'section') {
      for (const child of node.children) walk(child);
      return;
    }
    if (node.type === 'tabs') {
      for (const tab of node.tabs) {
        for (const child of tab.children) walk(child);
      }
    }
  };
  walk(block.root);
  return out;
}

const TRUE_COMPREHENSION_UI_TYPES = new Set<UiNode['type']>([
  'diagram',
  'calculator',
  'compare',
  'steps',
  'bars',
  'table',
  'checklist',
  'copy',
  'stat',
  'toggle',
  'button',
]);

/**
 * 识别“纯文字套壳卡片”反模式（含假 Tab / choice + 2x2 card 网格伪装）：
 * 若整块树中不包含任何真正的可视化/计算/对比/步骤/清单/数值原语，
 * 却用 card/section 容器包装多段普通文本或长段落，则判定为装饰性套壳并自动展平为 Markdown。
 */
export function isDecorativeProseUiBlock(block: IntelligentUiBlockV1): boolean {
  let hasSubstantiveUi = false;
  let containerCount = 0;
  let textCount = 0;
  let totalTextChars = 0;

  const walk = (node: UiNode) => {
    if (hasSubstantiveUi) return;
    if (TRUE_COMPREHENSION_UI_TYPES.has(node.type)) {
      hasSubstantiveUi = true;
      return;
    }
    if (node.type === 'section') {
      if (node.collapsible === true) {
        hasSubstantiveUi = true;
        return;
      }
      containerCount += 1;
      for (const child of node.children) walk(child);
      return;
    }
    if (node.type === 'card') {
      containerCount += 1;
      for (const child of node.children) walk(child);
      return;
    }
    if (node.type === 'stack' || node.type === 'grid') {
      for (const child of node.children) walk(child);
      return;
    }
    if (node.type === 'tabs') {
      for (const tab of node.tabs) {
        for (const child of tab.children) walk(child);
      }
      return;
    }
    if (node.type === 'text') {
      textCount += 1;
      totalTextChars += node.text.length;
    }
  };

  walk(block.root);
  return (
    !hasSubstantiveUi &&
    containerCount >= 1 &&
    textCount >= 1 &&
    (containerCount >= 2 || textCount >= 2 || totalTextChars >= 40)
  );
}

/** 将纯装饰性文字卡片块（含假 Tab / choice + grid）展平为干净的 Markdown（不泄露内部 slug）。 */
export function flattenDecorativeUiBlockToMarkdown(block: IntelligentUiBlockV1): string {
  const lines: string[] = [];

  const renderNode = (node: UiNode, nested = false): void => {
    switch (node.type) {
      case 'stack':
      case 'grid': {
        for (const child of node.children) renderNode(child, nested);
        return;
      }
      case 'tabs': {
        for (const tab of node.tabs) {
          lines.push(`### ${tab.label}`);
          for (const child of tab.children) renderNode(child, false);
        }
        return;
      }
      case 'card': {
        const textChildren = node.children.filter((c) => c.type !== 'divider');
        if (node.title) {
          if (textChildren.length === 1 && textChildren[0]?.type === 'text') {
            lines.push(`- **${node.title}**：${textChildren[0].text}`);
            return;
          }
          lines.push(`- **${node.title}**`);
          for (const child of textChildren) renderNode(child, true);
          return;
        }
        for (const child of textChildren) renderNode(child, nested);
        return;
      }
      case 'section': {
        lines.push(`### ${node.title}`);
        if (node.subtitle) lines.push(node.subtitle);
        for (const child of node.children) renderNode(child, false);
        return;
      }
      case 'heading': {
        lines.push(`### ${node.text}`);
        return;
      }
      case 'text': {
        lines.push(nested ? `  ${node.text}` : node.text);
        return;
      }
      case 'badge': {
        lines.push(nested ? `  「${node.text}」` : `「${node.text}」`);
        return;
      }
      case 'cite': {
        const title = node.title || '';
        const note = node.note?.trim() || '';
        if (title && note && note !== title) {
          lines.push(nested ? `  参考：《${title}》（${note}）` : `参考：《${title}》（${note}）`);
        }
        return;
      }
      default:
        return;
    }
  };

  renderNode(block.root);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
