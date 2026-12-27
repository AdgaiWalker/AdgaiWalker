/**
 * 按 slug 按需加载文章预渲染分片（apps/web/src/generated/posts/<slug>.json）。
 * - 首屏直接命中使用构建期预渲染内嵌 `#__WALKER_PAGE_DATA__`（零二次请求、零闪烁）
 * - SPA 导航仅懒加载目标 slug 的几 KB 分片，不拉全站正文包与 marked/DOMPurify
 */
import type { SiteLocale } from '@walker/shared/i18n';
import { readInlinePostShard } from './lib/page-data';
import type { PrecomputedPostShard } from './shared/precomputed-types';

const shardLoaders = import.meta.glob<{ default: PrecomputedPostShard }>('./generated/posts/*.json');
const shardCache = new Map<string, PrecomputedPostShard>();
const inflightShards = new Map<string, Promise<PrecomputedPostShard | null>>();
const testOverrides = new Map<string, PrecomputedPostShard | null>();

function shardKey(slug: string): string {
  return `./generated/posts/${slug}.json`;
}

export function hasStaticPostShard(slug: string): boolean {
  if (!slug) return false;
  if (testOverrides.has(slug)) return testOverrides.get(slug) !== null;
  if (shardCache.has(slug)) return true;
  return Object.prototype.hasOwnProperty.call(shardLoaders, shardKey(slug));
}

export function getCachedPostShard(slug: string, locale?: SiteLocale): PrecomputedPostShard | null {
  if (!slug) return null;
  if (testOverrides.has(slug)) return testOverrides.get(slug) ?? null;
  const cached = shardCache.get(slug);
  if (cached) return cached;
  const inline = readInlinePostShard(slug, locale);
  if (inline) {
    shardCache.set(slug, inline);
    return inline;
  }
  return null;
}

export function loadPostShard(
  slug: string,
  locale?: SiteLocale,
): Promise<PrecomputedPostShard | null> {
  if (!slug) return Promise.resolve(null);
  const cached = getCachedPostShard(slug, locale);
  if (cached) return Promise.resolve(cached);
  if (testOverrides.has(slug)) return Promise.resolve(testOverrides.get(slug) ?? null);

  const existing = inflightShards.get(slug);
  if (existing) return existing;

  const loader = shardLoaders[shardKey(slug)];
  if (!loader) return Promise.resolve(null);

  const promise = loader()
    .then((mod) => {
      const shard = (mod?.default ?? mod) as PrecomputedPostShard | undefined;
      inflightShards.delete(slug);
      if (!shard || shard.slug !== slug) return null;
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

export function prefetchPostShard(slug: string): void {
  if (!slug || getCachedPostShard(slug) || !hasStaticPostShard(slug)) return;
  void loadPostShard(slug);
}

/** 仅用于单元测试注入或清理分片状态。 */
export function setPostShardForTest(slug: string, shard: PrecomputedPostShard | null): void {
  testOverrides.set(slug, shard);
}

/** 仅用于单元测试重置分片缓存。 */
export function resetPostShardsForTest(): void {
  testOverrides.clear();
  shardCache.clear();
  inflightShards.clear();
}
