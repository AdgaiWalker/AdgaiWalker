/**
 * SPA 导航 metadata 同步（含多语言 <html lang>、og:locale、hreflang 与回退 canonical）。
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { isBrowsePostType } from '@walker/shared/content';
import {
  DEFAULT_LOCALE,
  getSiteRouteMetadata,
  LOCALE_META,
  localizePath,
  resolveLocaleFromPath,
  resolvePageHead,
  SITE_AUTHOR,
  SITE_NAME,
  siteAbsoluteUrl,
  stripLocalePrefix,
  type ResolvedPageHead,
  type ResolvePageHeadInput,
} from '@walker/shared/i18n';
import { getArticleVersionMeta, getArticleVersionsMeta } from '../article-versions';
import { getBrowseItems, getPostBySlug, useContentRevision, type ContentItem } from '../content';
import { getMessages } from '../i18n/messages';
import { useLocaleTranslations } from '../i18n/translations';
import { WEB_ROUTES } from '../shared/routes';

function upsertHeadTag<K extends 'meta' | 'link'>(
  tag: K,
  selector: string,
  init: (el: HTMLElementTagNameMap[K]) => void,
): void {
  let el = document.querySelector<HTMLElementTagNameMap[K]>(selector);
  if (!el) {
    el = document.createElement(tag);
    document.head.append(el);
  }
  init(el);
}

function syncMetadata(head: ResolvedPageHead): void {
  const canonical = siteAbsoluteUrl(head.canonicalPath);

  document.documentElement.lang = head.htmlLang;
  document.title = head.title;
  upsertHeadTag('link', 'link[rel="canonical"]', (el) => { el.rel = 'canonical'; el.href = canonical; });

  document.querySelectorAll('link[rel="alternate"][hreflang]').forEach((el) => el.remove());
  for (const alt of head.alternates) {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.hreflang = alt.hrefLang;
    link.href = alt.href;
    document.head.append(link);
  }

  const tags: Array<['name' | 'property', string, string]> = [
    ['name', 'description', head.description],
    ['name', 'author', SITE_AUTHOR.name],
    ['name', 'robots', head.indexable ? 'index, follow' : 'noindex, follow'],
    ['property', 'og:type', head.type],
    ['property', 'og:site_name', SITE_NAME],
    ['property', 'og:locale', LOCALE_META[head.locale].ogLocale],
    ['property', 'og:title', head.title],
    ['property', 'og:description', head.description],
    ['property', 'og:url', canonical],
    ['property', 'og:image', head.image],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', head.title],
    ['name', 'twitter:description', head.description],
    ['name', 'twitter:image', head.image],
  ];
  for (const [attr, key, val] of tags) {
    upsertHeadTag('meta', `meta[${attr}="${key}"]`, (el) => {
      el.setAttribute(attr, key);
      el.content = val;
    });
  }

  document.querySelectorAll('link[rel="alternate"][type="text/markdown"]').forEach((el) => el.remove());
  if (head.markdownPath) {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.type = 'text/markdown';
    link.href = siteAbsoluteUrl(head.markdownPath);
    document.head.append(link);
  }

  document.querySelectorAll('meta[property^="article:"]').forEach((el) => el.remove());
  if (head.articleMeta) {
    const vals: Array<[string, string]> = [
      ...(head.articleMeta.published ? [['article:published_time', head.articleMeta.published] as [string, string]] : []),
      ...(head.articleMeta.modified ? [['article:modified_time', head.articleMeta.modified] as [string, string]] : []),
      ['article:author', head.articleMeta.authorUrl],
      ...head.articleMeta.tags.map((tag): [string, string] => ['article:tag', tag]),
    ];
    for (const [property, content] of vals) {
      const el = document.createElement('meta');
      el.setAttribute('property', property);
      el.content = content;
      document.head.append(el);
    }
  }

  let script = document.querySelector<HTMLScriptElement>('#site-json-ld')
    ?? document.querySelector<HTMLScriptElement>('script[type="application/ld+json"]');
  if (!script) {
    script = document.createElement('script');
    script.type = 'application/ld+json';
    document.head.append(script);
  }
  script.id = 'site-json-ld';
  script.textContent = JSON.stringify(head.schema);
}

function parsePostSubroute(basePath: string): { slug: string; parts: string[]; item: ContentItem | undefined } | null {
  const prefix = `${WEB_ROUTES.browse}/`;
  if (!basePath.startsWith(prefix)) return null;
  const parts = basePath.slice(prefix.length).split('/');
  let slug = '';
  try {
    slug = decodeURIComponent(parts[0] ?? '');
  } catch {
    return null;
  }
  if (!slug) return null;
  return { slug, parts, item: getPostBySlug(slug) };
}

export function RouteMetadata() {
  const { pathname } = useLocation();
  const locale = resolveLocaleFromPath(pathname);
  const translations = useLocaleTranslations(locale);
  const contentRev = useContentRevision();

  useEffect(() => {
    const normalizedPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
    const basePath = stripLocalePrefix(normalizedPath);
    const messages = getMessages(locale);

    let input: ResolvePageHeadInput;
    const postRoute = parsePostSubroute(basePath);
    if (postRoute) {
      const { slug, parts, item } = postRoute;
      if (parts.length === 1 && item) {
        const tr = locale === DEFAULT_LOCALE ? undefined : translations.get(item.slug);
        input = {
          kind: 'post',
          slug: item.slug,
          title: item.title,
          summary: item.summary,
          date: item.date,
          updated: item.updated ?? '',
          revisedAt: item.revisedAt,
          author: item.author,
          image: item.image,
          section: item.series || item.domain || item.type,
          tags: item.tags,
          isBrowse: isBrowsePostType(item.type),
          readable: Boolean(item.aiUsePolicy?.readable),
          locale,
          availableLocales: tr ? [DEFAULT_LOCALE, locale] : [DEFAULT_LOCALE],
          translation: tr,
        };
      } else if (parts.length === 2 && parts[1] === 'history') {
        const versions = getArticleVersionsMeta(slug);
        if (item || versions.length > 0) {
          const title = item?.title ?? versions[versions.length - 1]?.title ?? slug;
          input = {
            kind: 'history',
            slug,
            title,
            versionCount: versions.length,
            isRemoved: !item,
            locale,
            historyTitleText: messages.meta.historyTitle(title),
            historyDescText: messages.meta.historyDesc(title, versions.length),
          };
        } else {
          input = {
            kind: 'not-found',
            pathname: normalizedPath,
            locale,
            title: messages.meta.notFoundTitle,
            description: messages.meta.notFoundDesc,
          };
        }
      } else if (parts.length === 3 && parts[1] === 'v') {
        const version = Number(parts[2]);
        const entry = Number.isInteger(version) && version >= 1 ? getArticleVersionMeta(slug, version) : null;
        if (entry) {
          const title = item?.title ?? entry.title ?? slug;
          input = {
            kind: 'version',
            slug,
            title,
            version: entry.version,
            publishedAt: entry.publishedAt,
            isRemoved: !item,
            locale,
            versionDescText: messages.meta.versionDesc(title, entry.version),
          };
        } else {
          input = {
            kind: 'not-found',
            pathname: normalizedPath,
            locale,
            title: messages.meta.notFoundTitle,
            description: messages.meta.notFoundDesc,
          };
        }
      } else {
        input = {
          kind: 'not-found',
          pathname: normalizedPath,
          locale,
          title: messages.meta.notFoundTitle,
          description: messages.meta.notFoundDesc,
        };
      }
    } else if (getSiteRouteMetadata(basePath, locale)) {
      input = {
        kind: 'static',
        basePath,
        locale,
        collectionItems:
          basePath === WEB_ROUTES.browse
            ? getBrowseItems().map((entry) => ({
                url: siteAbsoluteUrl(localizePath(`${WEB_ROUTES.browse}/${encodeURIComponent(entry.slug)}`, locale)),
                name: translations.get(entry.slug)?.title || entry.title,
              }))
            : undefined,
        notFoundTitle: messages.meta.notFoundTitle,
        notFoundDesc: messages.meta.notFoundDesc,
      };
    } else {
      input = {
        kind: 'not-found',
        pathname: normalizedPath,
        locale,
        title: messages.meta.notFoundTitle,
        description: messages.meta.notFoundDesc,
      };
    }

    syncMetadata(resolvePageHead(input));
  }, [pathname, locale, translations, contentRev]);

  return null;
}
