/**
 * 文章版本历史门面 —
 * 1) RouteMetadata 仅同步读取极小的 versions-meta.json（零正文）；
 * 2) 历史页与版本页按 slug 懒加载预渲染 HTML + 预计算 Diff 分片（versions/<slug>.json），
 *    首屏直出页直接水合 `#__WALKER_PAGE_DATA__`，永不导入全量 article-versions.json。
 */
import metaData from './generated/versions-meta.json';
import { readInlineArticleVersionsShard } from './lib/page-data';
import type {
  ArticleVersionMetaEntry,
  ArticleVersionsMetaProjection,
  PrecomputedArticleVersionsShard,
} from './shared/precomputed-types';

const metaArticles: Record<string, ArticleVersionMetaEntry[]> =
  (metaData as Partial<ArticleVersionsMetaProjection>).articles ?? {};

const shardLoaders = import.meta.glob<{ default: PrecomputedArticleVersionsShard }>(
  './generated/versions/*.json',
);
const shardCache = new Map<string, PrecomputedArticleVersionsShard>();
const inflightShards = new Map<string, Promise<PrecomputedArticleVersionsShard | null>>();
const testOverrides = new Map<string, PrecomputedArticleVersionsShard | null>();

function shardKey(slug: string): string {
  return `./generated/versions/${slug}.json`;
}

/** 升序版本元数据列表（不含正文/HTML）；无历史返回空数组 */
export function getArticleVersionsMeta(slug: string): ArticleVersionMetaEntry[] {
  const override = testOverrides.get(slug);
  if (override !== undefined) {
    return override ? override.versions : [];
  }
  return metaArticles[slug] ?? [];
}

/** 某一版元数据；不存在返回 null */
export function getArticleVersionMeta(
  slug: string,
  version: number,
): ArticleVersionMetaEntry | null {
  return getArticleVersionsMeta(slug).find((v) => v.version === version) ?? null;
}

/** 版本数（0 = 从未发布过版本） */
export function getArticleVersionCount(slug: string): number {
  return getArticleVersionsMeta(slug).length;
}

export function hasArticleVersionShard(slug: string): boolean {
  if (!slug) return false;
  if (testOverrides.has(slug)) return testOverrides.get(slug) !== null;
  if (shardCache.has(slug)) return true;
  return Object.prototype.hasOwnProperty.call(shardLoaders, shardKey(slug));
}

export function getCachedArticleVersionsShard(
  slug: string,
  expectedVersion?: number,
): PrecomputedArticleVersionsShard | null {
  if (!slug) return null;
  if (testOverrides.has(slug)) return testOverrides.get(slug) ?? null;
  const cached = shardCache.get(slug);
  if (cached) return cached;
  const inline = readInlineArticleVersionsShard(slug, expectedVersion);
  if (inline) {
    shardCache.set(slug, inline);
    return inline;
  }
  return null;
}

export function loadArticleVersionsShard(
  slug: string,
  expectedVersion?: number,
): Promise<PrecomputedArticleVersionsShard | null> {
  if (!slug) return Promise.resolve(null);
  const cached = getCachedArticleVersionsShard(slug, expectedVersion);
  if (cached) return Promise.resolve(cached);
  if (testOverrides.has(slug)) return Promise.resolve(testOverrides.get(slug) ?? null);

  const existing = inflightShards.get(slug);
  if (existing) return existing;

  const loader = shardLoaders[shardKey(slug)];
  if (!loader) return Promise.resolve(null);

  const promise = loader()
    .then((mod) => {
      const shard = (mod?.default ?? mod) as PrecomputedArticleVersionsShard | undefined;
      inflightShards.delete(slug);
      if (!shard || shard.slug !== slug || !Array.isArray(shard.versions)) return null;
      shardCache.set(slug, shard);
      return shard;
    })
    .catch(() => {
      inflightShards.delete(slug);
      return null;
    });

  inflightShards.set(slug, promise);
  return promise;
}

export function prefetchArticleVersionsShard(slug: string): void {
  if (!slug || getCachedArticleVersionsShard(slug) || !hasArticleVersionShard(slug)) return;
  void loadArticleVersionsShard(slug);
}

/** 仅用于单元测试注入或清理版本分片。 */
export function setArticleVersionsShardForTest(
  slug: string,
  shard: PrecomputedArticleVersionsShard | null,
): void {
  testOverrides.set(slug, shard);
}

/** 仅用于单元测试重置版本分片缓存。 */
export function resetArticleVersionsShardsForTest(): void {
  testOverrides.clear();
  shardCache.clear();
  inflightShards.clear();
}
