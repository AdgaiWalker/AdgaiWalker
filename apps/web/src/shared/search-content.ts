/**
 * 内容搜索纯函数（规则层 · 无 React / 无 IO）
 */
import { dualEntry } from './dual-entry';

export type SearchHit = { url: string; title: string };

export type SearchableItem = {
  slug: string;
  title: string;
  summary: string;
  body: string;
};

export type SearchScope = 'title-summary' | 'full';

type PreparedSearchItem = {
  item: SearchableItem;
  titleLower: string;
  summaryLower: string;
  bodyLower: string;
};

const preparedIndexCache = new WeakMap<readonly SearchableItem[], PreparedSearchItem[]>();

function getPreparedItems(items: readonly SearchableItem[]): PreparedSearchItem[] {
  let cached = preparedIndexCache.get(items);
  if (!cached) {
    cached = items.map((item) => ({
      item,
      titleLower: item.title.toLowerCase(),
      summaryLower: item.summary.toLowerCase(),
      bodyLower: item.body.toLowerCase(),
    }));
    preparedIndexCache.set(items, cached);
  }
  return cached;
}

const STOP_ZH = /[的了是在我你他她它这那有和与或把被从到去来不没怎么什么哪儿里吗呢吧啊]/g;

function extractTokens(query: string): string[] {
  const tokens = new Set<string>();
  const asciiMatches = query.match(/[a-z0-9]{2,}/g);
  if (asciiMatches) {
    for (const word of asciiMatches) tokens.add(word);
  }
  const cjkRuns = query.replace(STOP_ZH, ' ').match(/[\u4e00-\u9fff]{2,}/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return [...tokens];
}

function toHit(item: SearchableItem): SearchHit {
  return {
    url: `${dualEntry.browse.path}/${encodeURIComponent(item.slug)}`,
    title: item.title,
  };
}

/**
 * 默认只搜标题+摘要（轻量）；full 含正文。
 * 长句无精确子串命中时，退回分词打分匹配（不改短词语义）。
 */
export function searchContentItems(
  items: readonly SearchableItem[],
  query: string,
  limit = 12,
  scope: SearchScope = 'title-summary',
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q || limit <= 0) return [];

  const prepared = getPreparedItems(items);
  const isFull = scope === 'full';
  const exact: SearchHit[] = [];

  for (let i = 0; i < prepared.length; i += 1) {
    const entry = prepared[i]!;
    if (
      entry.titleLower.includes(q) ||
      entry.summaryLower.includes(q) ||
      (isFull && entry.bodyLower.includes(q))
    ) {
      exact.push(toHit(entry.item));
      if (exact.length >= limit) return exact;
    }
  }

  if (exact.length > 0 || q.length < 4) return exact;

  const tokens = extractTokens(q);
  if (tokens.length === 0) return [];

  const scored: Array<{ item: SearchableItem; score: number }> = [];
  for (let i = 0; i < prepared.length; i += 1) {
    const entry = prepared[i]!;
    let score = 0;
    for (let t = 0; t < tokens.length; t += 1) {
      const token = tokens[t]!;
      if (entry.titleLower.includes(token)) score += 3;
      else if (entry.summaryLower.includes(token)) score += 1;
      else if (isFull && entry.bodyLower && entry.bodyLower.includes(token)) score += 1;
    }
    if (score >= 2) scored.push({ item: entry.item, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => toHit(entry.item));
}
