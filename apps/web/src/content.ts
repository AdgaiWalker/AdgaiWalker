/**
 * 内容查询门面 — 绑定 gen 索引产物，向页面暴露已发布内容与主题线查询（不含正文）。
 * 依赖：generated/content-index.json、shared/content-series 纯函数。
 */
import { isBrowsePostType } from '@walker/shared';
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
const items: ContentItem[] = raw.items ?? [];
const browseItems: ContentItem[] = items.filter((d) => isBrowsePostType(d.type));
const itemsBySlug = new Map<string, ContentItem>(items.map((d) => [d.slug, d]));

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

export function getPostBySlug(slug: string): ContentItem | undefined {
  return itemsBySlug.get(slug);
}

export function getPostsBySeries(series: string): ContentItem[] {
  return getItemsBySeries(getBrowseItems(), series) as ContentItem[];
}

export function getSeriesNeighborsForSlug(slug: string): SeriesNeighbors {
  return getSeriesNeighbors(getBrowseItems(), slug);
}

const hydratedBrowseCache = new WeakMap<Readonly<Record<string, string>>, ContentItem[]>();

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
