/**
 * 公开站身份、URL 与 Schema.org JSON-LD 单一真相源（browser / node / scripts 通用）。
 * 统一规范站点域名、标题、作者、静态资产解析与结构化数据构图，避免前后端/预渲染各自漂移。
 */
import {
  DEFAULT_LOCALE,
  LOCALE_META,
  SUPPORTED_LOCALES,
  localizePath,
  stripLocalePrefix,
  type SiteLocale,
} from './i18n.js';

export const SITE_ORIGIN = 'https://www.iwalk.pro';
export const SITE_NAME = 'Walker';
export const SITE_TITLE = 'Walker · Dora';
export const SITE_DESCRIPTION =
  '人最贵的是注意力——我致力于探索并搭建普通人用得上的 AI 基建、工具与实践，帮人花更少的注意力，去做自己真正感兴趣、也面向未来的事。';
export const SITE_LANGUAGE = 'zh-CN';

export const SITE_DESCRIPTIONS: Readonly<Record<SiteLocale, string>> = {
  'zh-CN': SITE_DESCRIPTION,
  en: "Attention is a person's scarcest asset — I explore and build accessible AI infrastructure, tools, and workflows to help people spend less attention on busywork and more on what genuinely interests them and points to the future.",
};

export const SITE_AUTHOR = {
  name: 'Dora',
  url: `${SITE_ORIGIN}/me`,
  image: `${SITE_ORIGIN}/images/dora.jpg`,
} as const;

export const SITE_DEFAULT_IMAGE = `${SITE_ORIGIN}/images/hero-bg.png`;
export const SITE_WEBSITE_ID = `${SITE_ORIGIN}/#website`;
export const SITE_PERSON_ID = `${SITE_AUTHOR.url}#person`;

export interface SiteRouteMetadata {
  title: string;
  description: string;
  heading?: string;
  type?: 'website' | 'article' | 'profile';
  indexable?: boolean;
}

/** 公开静态页与独立 SPA 壳层路由唯一元数据字典（SSR 预渲染与浏览器客户端水合共用）。 */
export const SITE_ROUTE_METADATA: Readonly<Record<string, SiteRouteMetadata>> = {
  '/': {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  '/posts': {
    title: '文章 · Walker',
    description: 'Dora 公开的思考与实践记录，按「看见 · 用好 · 造物」三章归档，沿时间持续生长。',
  },
  '/graph': {
    title: '脉络 · Walker',
    description: 'Walker 公开内容的互引结构：谁引用了谁、哪些文章还没有互相引用。只由正文内链构成，不含模型推断。',
  },
  '/me': {
    title: `${SITE_AUTHOR.name} · 关于我`,
    description: 'Dora，05 年生，黑河学院 24 级艺术生，AI 实践主义者：用 AI 解决真实问题，把走过的路留成公开笔记本。',
    type: 'profile',
  },
  '/tools': {
    title: '问 · Walker',
    description: '说清一个真实卡点，拿到可以立即开始的下一步。',
    heading: '你卡在哪？',
    indexable: false,
  },
};

/** 英文站固定页元数据字典（与中文 SITE_ROUTE_METADATA 路径一一对应）。 */
export const SITE_ROUTE_METADATA_EN: Readonly<Record<string, SiteRouteMetadata>> = {
  '/': {
    title: SITE_TITLE,
    description: SITE_DESCRIPTIONS.en,
  },
  '/posts': {
    title: 'Essays · Walker',
    description: 'Dora’s public notes and experiments on seeing AI clearly, using it well, and building small tools.',
  },
  '/graph': {
    title: 'Graph · Walker',
    description: 'How Walker’s public notes cite each other — built strictly from in-body links, never model inference.',
  },
  '/me': {
    title: `${SITE_AUTHOR.name} · About`,
    description: 'Dora — art student turned AI practitioner, building small tools and keeping a public notebook.',
    type: 'profile',
  },
  '/tools': {
    title: 'Ask · Walker',
    description: 'Describe a real blocker and get a concrete smallest next step.',
    heading: 'Where are you stuck?',
    indexable: false,
  },
};

export const SITE_ROUTE_METADATA_BY_LOCALE: Readonly<Record<SiteLocale, Readonly<Record<string, SiteRouteMetadata>>>> = {
  'zh-CN': SITE_ROUTE_METADATA,
  en: SITE_ROUTE_METADATA_EN,
};

export function getSiteRouteMetadata(
  pathname: string,
  locale: SiteLocale = DEFAULT_LOCALE,
): SiteRouteMetadata | undefined {
  const basePath = stripLocalePrefix(pathname);
  return SITE_ROUTE_METADATA_BY_LOCALE[locale]?.[basePath] ?? SITE_ROUTE_METADATA[basePath];
}

export function buildAlternateLinks(
  pathname: string,
  availableLocales: readonly SiteLocale[] = SUPPORTED_LOCALES,
): Array<{ hrefLang: string; href: string }> {
  const basePath = stripLocalePrefix(pathname);
  const links = availableLocales.map((locale) => ({
    hrefLang: LOCALE_META[locale].htmlLang,
    href: siteAbsoluteUrl(localizePath(basePath, locale)),
  }));
  links.push({
    hrefLang: 'x-default',
    href: siteAbsoluteUrl(localizePath(basePath, DEFAULT_LOCALE)),
  });
  return links;
}

/** 解析公开站基址（优先使用显式覆盖 / PUBLIC_SITE_URL，缺省回落标准 www 域名并剥离末尾斜杠） */
export function resolvePublicSiteUrl(override?: string | null): string {
  const raw = override?.trim();
  return (raw || SITE_ORIGIN).replace(/\/+$/, '');
}

/** 构造公开站绝对 URL（自动补前导 `/` 并剥离非根路径末尾斜杠） */
export function siteAbsoluteUrl(pathname: string): string {
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${SITE_ORIGIN}${normalized === '/' ? '/' : normalized.replace(/\/$/, '')}`;
}

/** 将文章头图等相对/绝对地址统一归一为完整公开 URL；空值返回空串。 */
export function resolveSiteAssetUrl(asset: string | undefined | null): string {
  const trimmed = asset?.trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : siteAbsoluteUrl(trimmed);
}

/** 构造任意公开页面的基础 Schema.org 三节点（WebSite + Person + WebPage）。 */
export function buildCommonJsonLdNodes(
  pathname: string,
  title: string,
  description: string,
  locale: SiteLocale = DEFAULT_LOCALE,
): Array<Record<string, unknown>> {
  const url = siteAbsoluteUrl(pathname);
  const lang = LOCALE_META[locale].htmlLang;
  return [
    {
      '@type': 'WebSite',
      '@id': SITE_WEBSITE_ID,
      url: `${SITE_ORIGIN}/`,
      name: SITE_NAME,
      description: SITE_DESCRIPTIONS[locale],
      inLanguage: lang,
      publisher: { '@id': SITE_PERSON_ID },
    },
    {
      '@type': 'Person',
      '@id': SITE_PERSON_ID,
      name: SITE_AUTHOR.name,
      url: SITE_AUTHOR.url,
      image: SITE_AUTHOR.image,
    },
    {
      '@type': 'WebPage',
      '@id': `${url}#webpage`,
      url,
      name: title,
      description,
      isPartOf: { '@id': SITE_WEBSITE_ID },
      inLanguage: lang,
    },
  ];
}

export function buildCollectionJsonLdNode(options: {
  pathname: string;
  title: string;
  description: string;
  items: ReadonlyArray<{ url: string; name: string }>;
}): Record<string, unknown> {
  const url = siteAbsoluteUrl(options.pathname);
  return {
    '@type': 'CollectionPage',
    '@id': `${url}#collection`,
    url,
    name: options.title,
    description: options.description,
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: options.items.map((item, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        url: item.url,
        name: item.name,
      })),
    },
  };
}

export function buildProfilePageJsonLdNode(
  pathname: string,
  title: string,
): Record<string, unknown> {
  const url = siteAbsoluteUrl(pathname);
  return {
    '@type': 'ProfilePage',
    '@id': `${url}#profile`,
    url,
    name: title,
    mainEntity: { '@id': SITE_PERSON_ID },
  };
}

export function wrapJsonLdGraph(
  nodes: readonly Record<string, unknown>[],
): { '@context': 'https://schema.org'; '@graph': readonly Record<string, unknown>[] } {
  return {
    '@context': 'https://schema.org',
    '@graph': nodes,
  };
}

/** 构造文章详情页完整 Schema.org `@graph`（WebSite + WebPage + BlogPosting + Person + BreadcrumbList）。 */
export function buildBlogPostingJsonLdGraph(options: {
  pathname: string;
  browsePath: string;
  browseLabel?: string;
  title: string;
  summary: string;
  published: string;
  modified: string;
  authorName?: string;
  image?: string;
  section: string;
  tags: readonly string[];
  locale?: SiteLocale;
  contentLanguage?: string;
}) {
  const locale = options.locale ?? DEFAULT_LOCALE;
  const lang = options.contentLanguage ?? LOCALE_META[locale].htmlLang;
  const canonical = siteAbsoluteUrl(options.pathname);
  const authorName = options.authorName || SITE_AUTHOR.name;
  const image = resolveSiteAssetUrl(options.image);
  const [webSite, person, webPage] = buildCommonJsonLdNodes(options.pathname, options.title, options.summary, locale);
  const articleNode: Record<string, unknown> = {
    '@type': 'BlogPosting',
    '@id': `${canonical}#article`,
    url: canonical,
    mainEntityOfPage: { '@id': `${canonical}#webpage` },
    headline: options.title,
    description: options.summary,
    datePublished: options.published,
    dateModified: options.modified,
    author: { '@id': SITE_PERSON_ID, name: authorName },
    publisher: { '@id': SITE_PERSON_ID },
    inLanguage: lang,
    articleSection: options.section,
    keywords: options.tags,
    isAccessibleForFree: true,
  };
  if (image) articleNode.image = image;

  const homeUrl = siteAbsoluteUrl(localizePath('/', locale));
  return wrapJsonLdGraph([
    webSite!,
    { ...webPage!, breadcrumb: { '@id': `${canonical}#breadcrumb` } },
    articleNode,
    { ...person!, name: authorName },
    {
      '@type': 'BreadcrumbList',
      '@id': `${canonical}#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: SITE_NAME, item: homeUrl },
        { '@type': 'ListItem', position: 2, name: options.browseLabel ?? (locale === 'en' ? 'Essays' : '文章'), item: siteAbsoluteUrl(options.browsePath) },
        { '@type': 'ListItem', position: 3, name: options.title, item: canonical },
      ],
    },
  ]);
}
