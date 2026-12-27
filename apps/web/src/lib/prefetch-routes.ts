/**
 * 意图预取 —— 鼠标悬停或键盘聚焦导航/条目链接时按需预加载对应懒路由 chunk 与 slug 分片。
 * 路由加载器由顶层 App.tsx 注册（避免组件层反向依赖 pages/* 成环）；
 * 开启 Save-Data 省流模式时跳过，每个路由键 / 分片全局仅触发一次。
 */
import { stripLocalePrefix } from '@walker/shared/i18n';
import { prefetchArticleVersionsShard } from '../article-versions';
import { prefetchPostShard } from '../post-shards';
import { WEB_ROUTES } from '../shared/routes';
import { safeDecodeSlug } from '../shared/slug';

export type RoutePrefetchKey =
  | 'posts'
  | 'post-detail'
  | 'post-history'
  | 'post-version'
  | 'graph'
  | 'tools'
  | 'me';

const preloaders = new Map<RoutePrefetchKey, () => Promise<unknown>>();
const prefetched = new Set<RoutePrefetchKey>();

export function registerRoutePreloaders(
  loaders: Partial<Record<RoutePrefetchKey, () => Promise<unknown>>>,
): void {
  for (const [key, loader] of Object.entries(loaders) as Array<
    [RoutePrefetchKey, (() => Promise<unknown>) | undefined]
  >) {
    if (loader) preloaders.set(key, loader);
  }
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
  return nav.connection?.saveData === true;
}

interface ParsedPrefetchTarget {
  key: RoutePrefetchKey;
  postSlug?: string;
  versionSlug?: string;
}

function resolveRouteTarget(href: string): ParsedPrefetchTarget | null {
  const raw = href.split(/[?#]/)[0] || '/';
  const path = stripLocalePrefix(raw);
  if (path === WEB_ROUTES.browse) return { key: 'posts' };
  const browsePrefix = `${WEB_ROUTES.browse}/`;
  if (path.startsWith(browsePrefix)) {
    const rest = path.slice(browsePrefix.length);
    const parts = rest.split('/').filter(Boolean);
    if (parts.length === 1) {
      return { key: 'post-detail', postSlug: safeDecodeSlug(parts[0]!) };
    }
    if (parts.length === 2 && parts[1] === 'history') {
      return { key: 'post-history', versionSlug: safeDecodeSlug(parts[0]!) };
    }
    if (parts.length === 3 && parts[1] === 'v' && /^\d+$/.test(parts[2]!)) {
      return { key: 'post-version', versionSlug: safeDecodeSlug(parts[0]!) };
    }
    return null;
  }
  if (path === WEB_ROUTES.graph) return { key: 'graph' };
  if (path === WEB_ROUTES.ask) return { key: 'tools' };
  if (path === WEB_ROUTES.me) return { key: 'me' };
  return null;
}

export function prefetchRoute(href: string): void {
  if (isSaveDataEnabled()) return;
  const target = resolveRouteTarget(href);
  if (!target) return;

  if (!prefetched.has(target.key)) {
    const loader = preloaders.get(target.key);
    if (loader) {
      prefetched.add(target.key);
      void loader().catch(() => {
        prefetched.delete(target.key);
      });
    }
  }

  if (target.postSlug) {
    prefetchPostShard(target.postSlug);
  } else if (target.versionSlug) {
    prefetchArticleVersionsShard(target.versionSlug);
  }
}

export function prefetchProps(href: string): {
  onMouseEnter: () => void;
  onFocus: () => void;
} {
  const trigger = () => prefetchRoute(href);
  return { onMouseEnter: trigger, onFocus: trigger };
}
