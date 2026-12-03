/**
 * SPA 导航 metadata 同步。
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import {
  SITE_AUTHOR,
  SITE_DEFAULT_IMAGE,
  SITE_NAME,
  SITE_ROUTE_METADATA,
  buildBlogPostingJsonLdGraph,
  buildCollectionJsonLdNode,
  buildCommonJsonLdNodes,
  buildProfilePageJsonLdNode,
  resolveSiteAssetUrl,
  siteAbsoluteUrl,
  wrapJsonLdGraph,
} from '@walker/shared';
import { getBrowseItems, getPostBySlug, type ContentItem } from '../content';
import { WEB_ROUTES } from '../shared/routes';

type RouteMetadataValue = {
  title: string;
  description: string;
  canonicalPath: string;
  type?: 'website' | 'article' | 'profile';
  indexable?: boolean;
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

function syncMetadata(metadata: RouteMetadataValue, item?: ContentItem): void {
  const canonical = siteAbsoluteUrl(metadata.canonicalPath);
  const image = resolveSiteAssetUrl(item?.image)
    || (metadata.type === 'profile' ? SITE_AUTHOR.image : SITE_DEFAULT_IMAGE);

  document.title = metadata.title;
  upsertHeadTag('link', 'link[rel="canonical"]', (el) => { el.rel = 'canonical'; el.href = canonical; });

  const tags: Array<['name' | 'property', string, string]> = [
    ['name', 'description', metadata.description],
    ['name', 'author', SITE_AUTHOR.name],
    ['name', 'robots', metadata.indexable === false ? 'noindex, follow' : 'index, follow'],
    ['property', 'og:type', metadata.type || 'website'],
    ['property', 'og:site_name', SITE_NAME],
    ['property', 'og:locale', 'zh_CN'],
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
  if (item?.aiUsePolicy?.readable) {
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

  const schema = item
    ? buildBlogPostingJsonLdGraph({
        pathname: metadata.canonicalPath,
        browsePath: WEB_ROUTES.browse,
        title: item.title,
        summary: item.summary,
        published: item.date,
        modified: item.updated || item.date,
        authorName: item.author,
        image: item.image,
        section: item.series || item.domain || item.type,
        tags: item.tags,
      })
    : (() => {
        const nodes = buildCommonJsonLdNodes(metadata.canonicalPath, metadata.title, metadata.description);
        if (metadata.canonicalPath === WEB_ROUTES.browse) {
          nodes.push(buildCollectionJsonLdNode({
            pathname: metadata.canonicalPath,
            title: metadata.title,
            description: metadata.description,
            items: getBrowseItems().map((entry) => ({
              url: siteAbsoluteUrl(`${WEB_ROUTES.browse}/${encodeURIComponent(entry.slug)}`),
              name: entry.title,
            })),
          }));
        } else if (metadata.canonicalPath === WEB_ROUTES.me) {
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

function parsePostSubroute(normalizedPath: string): { slug: string; parts: string[]; item: ContentItem | undefined } | null {
  const prefix = `${WEB_ROUTES.browse}/`;
  if (!normalizedPath.startsWith(prefix)) return null;
  const parts = normalizedPath.slice(prefix.length).split('/');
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

  useEffect(() => {
    const normalizedPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
    const postRoute = parsePostSubroute(normalizedPath);
    if (postRoute) {
      const { slug, parts, item } = postRoute;
      if (parts.length === 1 && item) {
        syncMetadata({
          title: `${item.title} · ${SITE_NAME}`,
          description: item.summary,
          canonicalPath: `${WEB_ROUTES.browse}/${encodeURIComponent(item.slug)}`,
          type: 'article',
        }, item);
        return;
      }
      if ((parts.length === 2 && parts[1] === 'history') || (parts.length === 3 && parts[1] === 'v')) {
        let cancelled = false;
        void import('../article-versions').then(({ getArticleVersion, getArticleVersions }) => {
          if (cancelled) return;
          if (parts.length === 2) {
            const versions = getArticleVersions(slug);
            if (item || versions.length > 0) {
              const title = item?.title ?? versions[versions.length - 1]?.title ?? slug;
              syncMetadata({
                title: `版本历史 · ${title} · ${SITE_NAME}`,
                description: `${title} 的公开版本演进史，共 ${versions.length} 个版本`,
                canonicalPath: item ? `${WEB_ROUTES.browse}/${encodeURIComponent(slug)}` : normalizedPath,
                indexable: Boolean(item),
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
                description: `${title} 的历史版本 v${entry.version}`,
                canonicalPath: item ? `${WEB_ROUTES.browse}/${encodeURIComponent(slug)}` : normalizedPath,
                indexable: Boolean(item),
              });
              return;
            }
          }
          syncMetadata({
            title: `没有这页 · ${SITE_NAME}`,
            description: '链接可能已改名，或来自旧站路径。',
            canonicalPath: normalizedPath,
            indexable: false,
          });
        });
        return () => {
          cancelled = true;
        };
      }
    }

    const staticMeta = SITE_ROUTE_METADATA[normalizedPath];
    syncMetadata(
      staticMeta
        ? { ...staticMeta, canonicalPath: normalizedPath }
        : {
            title: `没有这页 · ${SITE_NAME}`,
            description: '链接可能已改名，或来自旧站路径。',
            canonicalPath: normalizedPath,
            indexable: false,
          },
    );
  }, [pathname]);

  return null;
}
