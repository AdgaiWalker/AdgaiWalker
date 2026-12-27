/**
 * 内容查询门面 — 绑定 gen 索引产物，向页面暴露已发布内容与主题线查询（不含正文）。
 * 依赖：generated/content-index.json、shared/content-series 纯函数。
 */
import { useSyncExternalStore } from 'react';
import { isBrowsePostType } from '@walker/shared/content';
import { collectReadablePublicSlugs } from './data/profile';
import data from './generated/content-index.json';
import {
  getContextualBacklinkItems,
  getItemsBySeries,
  getOutgoingRelatedItems,
  getSeriesNeighbors,
  type SeriesNeighbors,
} from './shared/content-series';

export interface ContentItem {
  slug: string;
  title: string;
  date: string;
  updated?: string;
  author?: string;
  type: string;
  form?: string;
  domain?: string;
  intent?: string;
  valueMode?: string;
  /** 生产链厅 condition|kit|lab|showcase|exchange */
  hall?: string;
  status?: string;
  summary: string;
  body: string;
  readingMinutes?: number;
  tags: string[];
  level?: string;
  emoji?: string;
  image?: string;
  url?: string;
  visibility: string;
  published: boolean;
  versionCount?: number;
  revisedAt?: string;
  series?: string;
  seriesOrder?: number | null;
  related?: string[];
  aiUsePolicy?: {
    level: string;
    readable: boolean;
    citable: boolean;
    actionable: boolean;
    reason: string;
  };
  resources?: Array<{
    name: string;
    url: string;
    type: string;
    description: string;
  }>;
}

export interface BacklinkEntry {
  post: ContentItem;
  snippet: string;
}

const raw = data as { items?: ContentItem[] };
const staticItems: ContentItem[] = raw.items ?? [];
let items: ContentItem[] = staticItems;
let browseItems: ContentItem[] = staticItems.filter((d) => isBrowsePostType(d.type));
let itemsBySlug = new Map<string, ContentItem>(staticItems.map((d) => [d.slug, d]));
let contentRevision = 0;
let hydratedBrowseCache = new WeakMap<Readonly<Record<string, string>>, ContentItem[]>();
const listeners = new Set<() => void>();

function emitContentChange(): void {
  contentRevision += 1;
  for (const listener of listeners) listener();
}

export function subscribeContentRevision(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getContentRevision(): number {
  return contentRevision;
}

export function useContentRevision(): number {
  return useSyncExternalStore(subscribeContentRevision, getContentRevision, getContentRevision);
}

/** 接入 R2 实时索引快照后原地替换只读索引并通知前台组件无刷新更新。 */
export function applyLiveContentIndex(nextItems: readonly ContentItem[]): void {
  items = [...nextItems];
  browseItems = items.filter((d) => isBrowsePostType(d.type));
  itemsBySlug = new Map<string, ContentItem>(items.map((d) => [d.slug, d]));
  hydratedBrowseCache = new WeakMap<Readonly<Record<string, string>>, ContentItem[]>();
  emitContentChange();
}

/** 仅用于测试重置回静态打包基线。 */
export function resetContentIndexToStatic(): void {
  applyLiveContentIndex(staticItems);
}

function toExcludeSet(
  excludeSlugs?: ReadonlyArray<string | null | undefined>,
): Set<string> | undefined {
  if (!excludeSlugs?.length) return undefined;
  return new Set(excludeSlugs.filter((s): s is string => Boolean(s)));
}

export function getAllItems(): ContentItem[] {
  return items;
}

/** 逛列表唯一数据门面（判定逻辑单一收口于 @walker/shared isBrowsePostType）。 */
export function getBrowseItems(): ContentItem[] {
  return browseItems;
}

/** 当前实时索引中公开且可读的文章 slug 集合（用于作品链接等站内入口的 fail-closed 校验）。 */
export function getReadablePublicSlugs(): Set<string> {
  return collectReadablePublicSlugs(browseItems);
}

export function getPostBySlug(slug: string): ContentItem | undefined {
  return itemsBySlug.get(slug);
}

export function getPostsBySeries(series: string): ContentItem[] {
  return getItemsBySeries(getBrowseItems(), series) as ContentItem[];
}

export function getSeriesNeighborsForSlug(slug: string): SeriesNeighbors {
  return getSeriesNeighbors(getBrowseItems(), slug);
}

function getHydratedBrowseItems(bodies?: Readonly<Record<string, string>>): ContentItem[] {
  if (!bodies) return browseItems;
  let cached = hydratedBrowseCache.get(bodies);
  if (!cached) {
    cached = browseItems.map((item) =>
      item.body ? item : { ...item, body: bodies[item.slug] ?? '' },
    );
    hydratedBrowseCache.set(bodies, cached);
  }
  return cached;
}

export function getBacklinksForPost(
  slug: string,
  excludeSlugs?: ReadonlyArray<string | null | undefined>,
  bodies?: Readonly<Record<string, string>>,
): BacklinkEntry[] {
  return getContextualBacklinkItems(
    getHydratedBrowseItems(bodies),
    slug,
    toExcludeSet(excludeSlugs),
  ).map(({ item, snippet }) => ({
    post: item as ContentItem,
    snippet,
  }));
}

export function getOutgoingRelatedPosts(
  slug: string,
  excludeSlugs?: ReadonlyArray<string | null | undefined>,
  bodies?: Readonly<Record<string, string>>,
): ContentItem[] {
  return getOutgoingRelatedItems(
    getHydratedBrowseItems(bodies),
    slug,
    toExcludeSet(excludeSlugs),
  ) as ContentItem[];
}
