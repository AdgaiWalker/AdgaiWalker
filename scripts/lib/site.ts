/**
 * 公开站身份与 URL 单一配置。
 * 构建脚本共用，避免 sitemap / canonical / feeds 各写一套域名与作者。
 */
import {
  SITE_AUTHOR,
  SITE_DESCRIPTION,
  SITE_LANGUAGE,
  SITE_NAME,
  SITE_ORIGIN,
  SITE_ROUTE_METADATA,
  SITE_TITLE,
  siteAbsoluteUrl,
} from '@walker/shared/i18n';

export { SITE_ORIGIN, SITE_NAME, SITE_TITLE, SITE_DESCRIPTION, SITE_LANGUAGE };

/** 这些路由在构建期拥有独立静态正文与 metadata，可以进入 sitemap。 */
export const INDEXABLE_STATIC_ROUTES = Object.entries(SITE_ROUTE_METADATA)
  .filter(([, meta]) => meta.indexable !== false)
  .map(([pathname]) => pathname);

/** 有独立首屏、但不进 sitemap 的客户端路由。禁止 rewrite 到首页 HTML。 */
export const SPA_SHELL_ROUTES = Object.entries(SITE_ROUTE_METADATA)
  .filter(([, meta]) => meta.indexable === false)
  .map(([pathname, meta]) => ({
    pathname,
    title: meta.title,
    heading: meta.heading ?? meta.title,
    description: meta.description,
  }));

/** Walker 是站名；人是 Dora。 */
export const AUTHOR = SITE_AUTHOR;

export const absoluteUrl = siteAbsoluteUrl;
