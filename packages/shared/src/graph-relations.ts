import { wikiLinkPattern } from './content.js';
import { extractBodyLinks, resolveVaultHref, stripLinkAnchor } from './graph-links.js';
import { GRAPH_DEFAULT_BROWSE_PATH } from './graph-types.js';

export interface RelatedSlugSource {
  slug: string;
  body?: string;
  related?: readonly string[];
}

export interface ContextualBacklink {
  slug: string;
  snippet: string;
}

const DEFAULT_BACKLINK_SNIPPET_LENGTH = 120;

function stripMarkdownAndWikiSyntax(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(wikiLinkPattern(), (_full, rawSlug: string, rawLabel?: string) => rawLabel?.trim() || stripLinkAnchor(rawSlug))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?)|^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*]+)\*/g, (_m, a, b, c, d, e) => a ?? b ?? c ?? d ?? e ?? '')
    .replace(/(^|[^\w])_([^_\n]+)_([^\w]|$)/g, '$1$2$3')
    .replace(/\s+/g, ' ')
    .trim();
}

function findCitationText(block: string, targetSlug: string, browsePath: string): string {
  for (const match of block.matchAll(wikiLinkPattern())) {
    const rawSlug = stripLinkAnchor(match[1] ?? '');
    if (rawSlug === targetSlug) return (match[2] ?? rawSlug).trim();
  }
  for (const match of block.matchAll(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (resolveVaultHref((match[2] ?? '').trim(), browsePath) === targetSlug) return (match[1] ?? '').trim();
  }
  return '';
}

function pickCitationBlock(body: string, targetSlug: string, browsePath: string): string {
  const normalized = body.replace(/\r\n?/g, '\n');
  for (const block of normalized.split(/\n{2,}/)) {
    if (!extractBodyLinks(block, { browsePath }).notes.some((note) => note.trim() === targetSlug)) continue;
    const lines = block.split('\n');
    if (lines.some((line) => /^\s*(?:[-*+]|\d+\.)\s+/.test(line))) {
      const hitLine = lines.find((line) =>
        extractBodyLinks(line, { browsePath }).notes.some((note) => note.trim() === targetSlug),
      );
      if (hitLine) return hitLine;
    }
    return block;
  }
  return normalized;
}

function cropSnippetAroundHit(cleaned: string, hitText: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (cleaned.length <= maxLength) return cleaned;
  if (maxLength === 1) return cleaned.slice(0, 1);

  const hitIdx = hitText ? cleaned.indexOf(hitText) : -1;
  if (hitIdx < 0 || hitIdx + hitText.length <= maxLength - 1) return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;

  let sentenceStart = 0;
  for (const sep of cleaned.slice(0, hitIdx).matchAll(/[。！？.!?]\s*/g)) {
    const end = (sep.index ?? 0) + sep[0].length;
    if (end <= hitIdx) sentenceStart = end;
  }
  const leadEllipsis = sentenceStart > 0 ? '…' : '';
  const tailBudget = maxLength - leadEllipsis.length - 1;
  if (hitIdx + hitText.length - sentenceStart <= tailBudget) {
    return `${leadEllipsis}${cleaned.slice(sentenceStart, sentenceStart + tailBudget).trimEnd()}…`.slice(0, maxLength);
  }
  const centerBudget = Math.max(1, maxLength - 2);
  const start = Math.max(0, Math.min(cleaned.length - centerBudget, hitIdx - Math.floor((centerBudget - hitText.length) / 2)));
  const prefix = start > 0 ? '…' : '';
  const suffix = start + centerBudget < cleaned.length ? '…' : '';
  return `${prefix}${cleaned.slice(start, start + maxLength - prefix.length - suffix.length).trim()}${suffix}`;
}

function createSlugCollector(
  bySlug: ReadonlyMap<string, RelatedSlugSource>,
  selfSlug: string,
  exclude?: ReadonlySet<string>,
) {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string): void => {
    const key = candidate.trim();
    if (!key || key === selfSlug || seen.has(key) || !bySlug.has(key) || exclude?.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  return { out, push };
}

type RelationIndexSnapshotEntry = {
  item: RelatedSlugSource;
  slug: string;
  body: string | undefined;
};

type RelationIndex = {
  snapshot: RelationIndexSnapshotEntry[];
  bySlug: Map<string, RelatedSlugSource>;
  outgoing: Map<string, string[]>;
  incoming: Map<string, RelatedSlugSource[]>;
};

const relationIndexCache = new WeakMap<readonly RelatedSlugSource[], Map<string, RelationIndex>>();

function isRelationIndexFresh(index: RelationIndex, items: readonly RelatedSlugSource[]): boolean {
  if (index.snapshot.length !== items.length) return false;
  for (let i = 0; i < items.length; i += 1) {
    const entry = index.snapshot[i]!;
    const item = items[i]!;
    if (entry.item !== item || entry.slug !== item.slug || entry.body !== item.body) {
      return false;
    }
  }
  return true;
}

function getRelationIndex(
  items: readonly RelatedSlugSource[],
  browsePath: string,
): RelationIndex {
  let byPath = relationIndexCache.get(items);
  if (!byPath) {
    byPath = new Map();
    relationIndexCache.set(items, byPath);
  }
  const existing = byPath.get(browsePath);
  if (existing && isRelationIndexFresh(existing, items)) return existing;

  const snapshot: RelationIndexSnapshotEntry[] = new Array(items.length);
  const bySlug = new Map<string, RelatedSlugSource>();
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, RelatedSlugSource[]>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    snapshot[i] = { item, slug: item.slug, body: item.body };
    bySlug.set(item.slug, item);
  }
  for (const item of items) {
    if (!item.body) continue;
    const notes = extractBodyLinks(item.body, { browsePath }).notes;
    outgoing.set(item.slug, notes);
    const seenTargets = new Set<string>();
    for (const rawTarget of notes) {
      const target = rawTarget.trim();
      if (!target || seenTargets.has(target)) continue;
      seenTargets.add(target);
      let list = incoming.get(target);
      if (!list) {
        list = [];
        incoming.set(target, list);
      }
      list.push(item);
    }
  }

  const index: RelationIndex = { snapshot, bySlug, outgoing, incoming };
  byPath.set(browsePath, index);
  return index;
}

/** 仅提取单篇文章的主动出链 + 存量 related（不包含其他文章对它的反向引用）。 */
export function extractOutgoingSlugs(
  items: readonly RelatedSlugSource[],
  slug: string,
  options?: { browsePath?: string; excludeSlugs?: ReadonlySet<string> },
): string[] {
  const browsePath = options?.browsePath ?? GRAPH_DEFAULT_BROWSE_PATH;
  const index = getRelationIndex(items, browsePath);
  const current = index.bySlug.get(slug);
  if (!current) return [];

  const { out, push } = createSlugCollector(index.bySlug, slug, options?.excludeSlugs);
  for (const target of index.outgoing.get(slug) ?? []) push(target);
  for (const ref of current.related ?? []) push(ref);
  return out;
}

/** 抽取其他公开文章中引用 `targetSlug` 的自然段原句语境摘录（去掉 Markdown 与 `[[]]` 符号，裁剪至 `<=120` 字）。 */
export function extractContextualBacklinks(
  items: readonly RelatedSlugSource[],
  targetSlug: string,
  options?: { browsePath?: string; excludeSlugs?: ReadonlySet<string>; maxLength?: number },
): ContextualBacklink[] {
  const target = targetSlug.trim();
  if (!target) return [];

  const browsePath = options?.browsePath ?? GRAPH_DEFAULT_BROWSE_PATH;
  const exclude = options?.excludeSlugs;
  const maxLength = options?.maxLength ?? DEFAULT_BACKLINK_SNIPPET_LENGTH;
  const index = getRelationIndex(items, browsePath);
  const sources = index.incoming.get(target);
  if (!sources || sources.length === 0) return [];

  const out: ContextualBacklink[] = [];
  const seen = new Set<string>();

  for (const other of sources) {
    const sourceSlug = other.slug.trim();
    if (!sourceSlug || sourceSlug === target || seen.has(sourceSlug) || exclude?.has(sourceSlug) || !other.body) {
      continue;
    }
    seen.add(sourceSlug);

    const block = pickCitationBlock(other.body, target, browsePath);
    const hitText = findCitationText(block, target, browsePath);
    out.push({ slug: sourceSlug, snippet: cropSnippetAroundHit(stripMarkdownAndWikiSyntax(block), hitText, maxLength) });
  }
  return out;
}

/**
 * 推导单篇文章的关联文章 slug 列表（网状关联唯一真源）：
 * 按「正文出链 → 其他文章的反向入链 → 存量 related 兼容项」顺序聚合去重，
 * 过滤不存在的 slug、自环与指定排除项（如已展示的上下篇）。
 */
export function deriveRelatedSlugs(
  items: readonly RelatedSlugSource[],
  slug: string,
  options?: { browsePath?: string; excludeSlugs?: ReadonlySet<string> },
): string[] {
  const browsePath = options?.browsePath ?? GRAPH_DEFAULT_BROWSE_PATH;
  const index = getRelationIndex(items, browsePath);
  const current = index.bySlug.get(slug);
  if (!current) return [];

  const { out, push } = createSlugCollector(index.bySlug, slug, options?.excludeSlugs);
  for (const target of index.outgoing.get(slug) ?? []) push(target);
  for (const other of index.incoming.get(slug) ?? []) {
    if (other.slug !== slug) push(other.slug);
  }
  for (const ref of current.related ?? []) push(ref);
  return out;
}
