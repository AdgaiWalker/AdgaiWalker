/**
 * 读取构建期预渲染页内嵌的 `#__WALKER_PAGE_DATA__` 水合数据，并严格按路由参数校验：
 * SPA 站内跳转到其他 slug / 版本 / 语言时，绝不误用首屏 SSR 留下的旧页面数据。
 */
import type { SiteLocale } from '@walker/shared/i18n';
import type {
  PrecomputedArticleVersionsShard,
  PrecomputedPostShard,
  WalkerPageDataIsland,
} from '../shared/precomputed-types';

function readPageDataIsland(): WalkerPageDataIsland | null {
  if (typeof document === 'undefined') return null;
  const el = document.getElementById('__WALKER_PAGE_DATA__');
  const raw = el?.textContent?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WalkerPageDataIsland> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.kind === 'post' && typeof parsed.slug === 'string' && parsed.data) {
      return parsed as WalkerPageDataIsland;
    }
    if (parsed.kind === 'versions' && typeof parsed.slug === 'string' && parsed.data) {
      return parsed as WalkerPageDataIsland;
    }
    return null;
  } catch {
    return null;
  }
}

export function readInlinePostShard(
  slug: string,
  locale?: SiteLocale,
): PrecomputedPostShard | null {
  const island = readPageDataIsland();
  if (!island || island.kind !== 'post') return null;
  if (island.slug !== slug || island.data.slug !== slug) return null;
  if (locale && island.locale && island.locale !== locale) return null;
  return island.data;
}

export function readInlineArticleVersionsShard(
  slug: string,
  expectedVersion?: number,
): PrecomputedArticleVersionsShard | null {
  const island = readPageDataIsland();
  if (!island || island.kind !== 'versions') return null;
  if (island.slug !== slug || island.data.slug !== slug) return null;
  if (!Array.isArray(island.data.versions)) return null;
  if (expectedVersion !== undefined) {
    if (island.version !== undefined && island.version !== expectedVersion) return null;
  } else if (island.version !== undefined) {
    return null;
  }
  return island.data;
}
