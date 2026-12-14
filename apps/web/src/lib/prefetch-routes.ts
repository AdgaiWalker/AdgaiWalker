/**
 * 意图预取 —— 鼠标悬停或键盘聚焦导航/条目链接时按需预加载对应懒路由 chunk。
 * 路由加载器由顶层 App.tsx 注册（避免组件层反向依赖 pages/* 成环）；
 * 开启 Save-Data 省流模式时跳过，每个路由键全局仅触发一次。
 */
import { stripLocalePrefix } from '@walker/shared';
import { WEB_ROUTES } from '../shared/routes';

export type RoutePrefetchKey = 'posts' | 'post-detail' | 'graph' | 'tools' | 'me';

const preloaders = new Map<RoutePrefetchKey, () => Promise<unknown>>();
const prefetched = new Set<RoutePrefetchKey>();

export function registerRoutePreloaders(
  loaders: Partial<Record<RoutePrefetchKey, () => Promise<unknown>>>,
): void {
  for (const [key, loader] of Object.entries(loaders) as Array<[RoutePrefetchKey, (() => Promise<unknown>) | undefined]>) {
    if (loader) preloaders.set(key, loader);
  }
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
  return nav.connection?.saveData === true;
}

function resolveRouteKey(href: string): RoutePrefetchKey | null {
  const raw = href.split(/[?#]/)[0] || '/';
  const path = stripLocalePrefix(raw);
  if (path === WEB_ROUTES.browse) return 'posts';
  if (path.startsWith(`${WEB_ROUTES.browse}/`) && !path.endsWith('/history') && !/\/v\/\d+$/.test(path)) {
    return 'post-detail';
  }
  if (path === WEB_ROUTES.graph) return 'graph';
  if (path === WEB_ROUTES.ask) return 'tools';
  if (path === WEB_ROUTES.me) return 'me';
  return null;
}

export function prefetchRoute(href: string): void {
  if (isSaveDataEnabled()) return;
  const key = resolveRouteKey(href);
  if (!key || prefetched.has(key)) return;
  const loader = preloaders.get(key);
  if (!loader) return;
  prefetched.add(key);
  void loader().catch(() => {
    prefetched.delete(key);
  });
}

export function prefetchProps(href: string): {
  onMouseEnter: () => void;
  onFocus: () => void;
} {
  const trigger = () => prefetchRoute(href);
  return { onMouseEnter: trigger, onFocus: trigger };
}
