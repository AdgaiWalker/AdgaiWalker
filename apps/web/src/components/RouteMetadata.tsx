/**
 * SPA 导航 metadata 同步（含多语言 <html lang>、og:locale、hreflang 与回退 canonical）。
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import {
  buildAlternateLinks,
  buildBlogPostingJsonLdGraph,
  buildCollectionJsonLdNode,
  buildCommonJsonLdNodes,
  buildProfilePageJsonLdNode,
  DEFAULT_LOCALE,
  getSiteRouteMetadata,
  LOCALE_META,
  localizePath,
  resolveLocaleFromPath,
  resolveSiteAssetUrl,
  SITE_AUTHOR,
  SITE_DEFAULT_IMAGE,
  SITE_NAME,
  siteAbsoluteUrl,
  stripLocalePrefix,
  wrapJsonLdGraph,
  type SiteLocale,
} from '@walker/shared';
import { getBrowseItems, getPostBySlug, useContentRevision, type ContentItem } from '../content';
import { getMessages } from '../i18n/messages';
import { useLocaleTranslations } from '../i18n/translations';
import { WEB_ROUTES } from '../shared/routes';

type RouteMetadataValue = {
  title: string;
  description: string;
  canonicalPath: string;
  locale: SiteLocale;
  type?: 'website' | 'article' | 'profile';
  indexable?: boolean;
  alternates?: ReadonlyArray<{ hrefLang: string; href: string }>;
  contentLanguage?: string;
};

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

function syncMetadata(
  metadata: RouteMetadataValue,
  item?: ContentItem,
  translations?: ReadonlyMap<string, { title: string }>,
): void {
  const locale = metadata.locale;
  const canonical = siteAbsoluteUrl(metadata.canonicalPath);
  const image = resolveSiteAssetUrl(item?.image)
    || (metadata.type === 'profile' ? SITE_AUTHOR.image : SITE_DEFAULT_IMAGE);

  document.documentElement.lang = LOCALE_META[locale].htmlLang;
  document.title = metadata.title;
  upsertHeadTag('link', 'link[rel="canonical"]', (el) => { el.rel = 'canonical'; el.href = canonical; });

  document.querySelectorAll('link[rel="alternate"][hreflang]').forEach((el) => el.remove());
  for (const alt of metadata.alternates ?? []) {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.hreflang = alt.hrefLang;
    link.href = alt.href;
    document.head.append(link);
  }

  const tags: Array<['name' | 'property', string, string]> = [
    ['name', 'description', metadata.description],
    ['name', 'author', SITE_AUTHOR.name],
    ['name', 'robots', metadata.indexable === false ? 'noindex, follow' : 'index, follow'],
    ['property', 'og:type', metadata.type || 'website'],
    ['property', 'og:site_name', SITE_NAME],
    ['property', 'og:locale', LOCALE_META[locale].ogLocale],
    ['property', 'og:title', metadata.title],
    ['property', 'og:description', metadata.description],
    ['property', 'og:url', canonical],
    ['property', 'og:image', image],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', metadata.title],
    ['name', 'twitter:description', metadata.description],
    ['name', 'twitter:image', image],
  ];
  for (const [attr, key, val] of tags) {
    upsertHeadTag('meta', `meta[${attr}="${key}"]`, (el) => {
      el.setAttribute(attr, key);
      el.content = val;
    });
  }

  document.querySelectorAll('link[rel="alternate"][type="text/markdown"]').forEach((el) => el.remove());
  if (item?.aiUsePolicy?.readable && locale === DEFAULT_LOCALE) {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.type = 'text/markdown';
    link.href = siteAbsoluteUrl(`${WEB_ROUTES.browse}/${encodeURIComponent(item.slug)}/index.md`);
    document.head.append(link);
  }

  document.querySelectorAll('meta[property^="article:"]').forEach((el) => el.remove());
  if (item) {
    const vals = [
      ['article:published_time', item.date],
      ['article:modified_time', item.updated || item.date],
      ['article:author', SITE_AUTHOR.url],
      ...item.tags.map((tag) => ['article:tag', tag]),
    ];
    for (const [property, content] of vals) {
      const el = document.createElement('meta');
      el.setAttribute('property', property);
      el.content = content;
      document.head.append(el);
    }
  }

  const baseCanonical = stripLocalePrefix(metadata.canonicalPath);
  const schema = item
    ? buildBlogPostingJsonLdGraph({
        pathname: metadata.canonicalPath,
        browsePath: localizePath(WEB_ROUTES.browse, locale),
        title: metadata.title.replace(new RegExp(`\\s*·\\s*${SITE_NAME}$`), ''),
        summary: metadata.description,
        published: item.date,
        modified: item.updated || item.date,
        authorName: item.author,
        image: item.image,
        section: item.series || item.domain || item.type,
        tags: item.tags,
        locale,
        contentLanguage: metadata.contentLanguage,
      })
    : (() => {
        const nodes = buildCommonJsonLdNodes(metadata.canonicalPath, metadata.title, metadata.description, locale);
        if (baseCanonical === WEB_ROUTES.browse) {
          nodes.push(buildCollectionJsonLdNode({
            pathname: metadata.canonicalPath,
            title: metadata.title,
            description: metadata.description,
            items: getBrowseItems().map((entry) => ({
              url: siteAbsoluteUrl(localizePath(`${WEB_ROUTES.browse}/${encodeURIComponent(entry.slug)}`, locale)),
              name: translations?.get(entry.slug)?.title || entry.title,
            })),
          }));
        } else if (baseCanonical === WEB_ROUTES.me) {
          nodes.push(buildProfilePageJsonLdNode(metadata.canonicalPath, metadata.title));
        }
        return wrapJsonLdGraph(nodes);
      })();

  let script = document.querySelector<HTMLScriptElement>('#site-json-ld')
    ?? document.querySelector<HTMLScriptElement>('script[type="application/ld+json"]');
  if (!script) {
    script = document.createElement('script');
    script.type = 'application/ld+json';
    document.head.append(script);
  }
  script.id = 'site-json-ld';
  script.textContent = JSON.stringify(schema);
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
    const postRoute = parsePostSubroute(basePath);
    if (postRoute) {
      const { slug, parts, item } = postRoute;
      if (parts.length === 1 && item) {
        const tr = locale === DEFAULT_LOCALE ? undefined : translations.get(item.slug);
        const hasTranslation = Boolean(tr);
        const title = tr?.title || item.title;
        const description = tr?.summary || item.summary;
        const zhPath = `${WEB_ROUTES.browse}/${encodeURIComponent(item.slug)}`;
        const locPath = localizePath(zhPath, locale);
        syncMetadata({
          title: `${title} · ${SITE_NAME}`,
          description,
          canonicalPath: locale === DEFAULT_LOCALE || hasTranslation ? locPath : zhPath,
          locale,
          type: 'article',
          indexable: locale === DEFAULT_LOCALE || hasTranslation,
          alternates: hasTranslation ? buildAlternateLinks(zhPath, [DEFAULT_LOCALE, locale]) : [],
          contentLanguage:
            locale === DEFAULT_LOCALE || hasTranslation
              ? LOCALE_META[locale].htmlLang
              : LOCALE_META[DEFAULT_LOCALE].htmlLang,
        }, item);
        return;
      }
      if ((parts.length === 2 && parts[1] === 'history') || (parts.length === 3 && parts[1] === 'v')) {
        let cancelled = false;
        void import('../article-versions').then(({ getArticleVersion, getArticleVersions }) => {
          if (cancelled) return;
          const zhCurrent = `${WEB_ROUTES.browse}/${encodeURIComponent(slug)}`;
          if (parts.length === 2) {
            const versions = getArticleVersions(slug);
            if (item || versions.length > 0) {
              const title = item?.title ?? versions[versions.length - 1]?.title ?? slug;
              syncMetadata({
                title: `${messages.meta.historyTitle(title)} · ${SITE_NAME}`,
                description: messages.meta.historyDesc(title, versions.length),
                canonicalPath: item ? zhCurrent : normalizedPath,
                locale,
                indexable: Boolean(item) && locale === DEFAULT_LOCALE,
              });
              return;
            }
          } else {
            const version = Number(parts[2]);
            const entry = Number.isInteger(version) && version >= 1 ? getArticleVersion(slug, version) : null;
            if (entry) {
              const title = item?.title ?? entry.title ?? slug;
              syncMetadata({
                title: `${title} v${entry.version} · ${SITE_NAME}`,
                description: messages.meta.versionDesc(title, entry.version),
                canonicalPath: item ? zhCurrent : normalizedPath,
                locale,
                indexable: Boolean(item) && locale === DEFAULT_LOCALE,
              });
              return;
            }
          }
          syncMetadata({
            title: `${messages.meta.notFoundTitle} · ${SITE_NAME}`,
            description: messages.meta.notFoundDesc,
            canonicalPath: normalizedPath,
            locale,
            indexable: false,
          });
        });
        return () => {
          cancelled = true;
        };
      }
    }

    const staticMeta = getSiteRouteMetadata(basePath, locale);
    syncMetadata(
      staticMeta
        ? {
            ...staticMeta,
            canonicalPath: localizePath(basePath, locale),
            locale,
            alternates: buildAlternateLinks(basePath),
          }
        : {
            title: `${messages.meta.notFoundTitle} · ${SITE_NAME}`,
            description: messages.meta.notFoundDesc,
            canonicalPath: normalizedPath,
            locale,
            indexable: false,
          },
      undefined,
      translations,
    );
  }, [pathname, locale, translations, contentRev]);

  return null;
}
