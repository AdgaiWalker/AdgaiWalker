/**
 * 主题线 / 系列邻篇 / 双向关联解析 — 纯函数，无 IO。
 */
import { extractContextualBacklinks, extractOutgoingSlugs } from '@walker/shared/graph';

export type SeriesContentItem = {
  slug: string;
  title: string;
  date: string;
  body?: string;
  series?: string;
  seriesOrder?: number | null;
  related?: string[];
};

export type SeriesNeighbors = {
  prev: SeriesContentItem | null;
  next: SeriesContentItem | null;
};

function seriesKey(item: SeriesContentItem): string {
  return (item.series ?? '').trim();
}

function compareSeriesOrder(a: SeriesContentItem, b: SeriesContentItem): number {
  const ao = typeof a.seriesOrder === 'number' && Number.isFinite(a.seriesOrder) ? a.seriesOrder : null;
  const bo = typeof b.seriesOrder === 'number' && Number.isFinite(b.seriesOrder) ? b.seriesOrder : null;
  if (ao !== null && bo !== null && ao !== bo) return ao - bo;
  if (ao !== null && bo === null) return -1;
  if (ao === null && bo !== null) return 1;
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

export function getItemsBySeries(items: readonly SeriesContentItem[], series: string): SeriesContentItem[] {
  const key = series.trim();
  return items.filter((i) => seriesKey(i) === key).slice().sort(compareSeriesOrder);
}

export function getSeriesNeighbors(items: readonly SeriesContentItem[], slug: string): SeriesNeighbors {
  const current = items.find((i) => i.slug === slug);
  if (!current || !seriesKey(current)) return { prev: null, next: null };
  const line = getItemsBySeries(items, seriesKey(current));
  const idx = line.findIndex((i) => i.slug === slug);
  if (idx < 0) return { prev: null, next: null };
  return { prev: idx > 0 ? line[idx - 1]! : null, next: idx < line.length - 1 ? line[idx + 1]! : null };
}

export interface ContextualBacklinkItem {
  item: SeriesContentItem;
  snippet: string;
}

export function getContextualBacklinkItems(
  items: readonly SeriesContentItem[],
  slug: string,
  excludeSlugs?: ReadonlySet<string>,
): ContextualBacklinkItem[] {
  const bySlug = new Map(items.map((i) => [i.slug, i]));
  return extractContextualBacklinks(items, slug, { excludeSlugs })
    .map((hit) => {
      const item = bySlug.get(hit.slug);
      return item ? { item, snippet: hit.snippet } : null;
    })
    .filter((entry): entry is ContextualBacklinkItem => Boolean(entry));
}

export function getOutgoingRelatedItems(
  items: readonly SeriesContentItem[],
  slug: string,
  excludeSlugs?: ReadonlySet<string>,
): SeriesContentItem[] {
  const bySlug = new Map(items.map((i) => [i.slug, i]));
  return extractOutgoingSlugs(items, slug, { excludeSlugs })
    .map((target) => bySlug.get(target))
    .filter((item): item is SeriesContentItem => Boolean(item));
}
