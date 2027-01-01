import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  expandWikiLinks,
  wikiLinkPattern,
  type GeneratedContentItem,
  type ProjectedArticleVersion,
} from '@walker/shared/content';
import {
  DEFAULT_LOCALE,
  LOCALE_META,
  localizePath,
  SECONDARY_LOCALES,
  SITE_AUTHOR,
  SITE_DEFAULT_IMAGE,
  SITE_LANGUAGE,
  SITE_NAME,
  siteAbsoluteUrl,
  type GeneratedTranslationItem,
  type ResolvedPageHead,
  type SecondaryLocale,
  type SiteLocale,
} from '@walker/shared/i18n';
import { enhanceArticleMediaHtml } from '@walker/shared/media';
import { demoteBodyHeadings } from '../../apps/web/src/shared/article-outline';
import { fromRoot } from './paths';

type HtmlToken = { text: string };
type RendererLike = { html: (token: HtmlToken) => string };
type MarkedModule = {
  marked: {
    parse: (
      markdown: string,
      options: { gfm: boolean; breaks: boolean; renderer: RendererLike },
    ) => string | Promise<string>;
  };
  Renderer: new () => RendererLike;
};

export interface PrerenderManifestData {
  buildId?: string;
  gitCommit?: string | null;
  items?: Array<{ slug: string; hash: string }>;
}

export interface PrerenderContext {
  distDir: string;
  viteTemplate: string;
  publicItems: GeneratedContentItem[];
  docs: GeneratedContentItem[];
  allBySlug: ReadonlyMap<string, GeneratedContentItem>;
  translationsByLocale: ReadonlyMap<SecondaryLocale, ReadonlyMap<string, GeneratedTranslationItem>>;
  articleVersions: Record<string, ProjectedArticleVersion[]>;
  buildId: string;
  gitCommit: string;
  contentHashesBySlug: ReadonlyMap<string, string>;
  renderMarkdown: (markdown: string, locale?: SiteLocale) => string;
}

export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 静态正文里的语言切换链接：无 JS 的爬虫也能从一个语言的页面发现另一语言的对应页
 * （客户端 SiteHeader 的语言切换是按钮，静态 HTML 里没有可抓取的 <a>）。
 */
export function renderLocaleSwitchLink(basePath: string, locale: SiteLocale): string {
  const target: SiteLocale = locale === DEFAULT_LOCALE ? SECONDARY_LOCALES[0]! : DEFAULT_LOCALE;
  const { htmlLang, nativeLabel } = LOCALE_META[target];
  const href = localizePath(basePath, target);
  return `<a href="${escapeHtml(href)}" hreflang="${escapeHtml(htmlLang)}" lang="${escapeHtml(htmlLang)}">${escapeHtml(nativeLabel)}</a>`;
}

export function escapeJsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/"(?:\\.|[^"\\])*"/g, (str) => str.replace(/\[\[/g, '\\u005b\\u005b'));
}

export function safeDate(value: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function displayDate(value: string): string {
  const iso = safeDate(value);
  return iso ? iso.slice(0, 10) : '';
}

export function isSafeRenderedUrl(value: string): boolean {
  const decoded = value
    .trim()
    .replace(/&colon;|&#58;|&#x3a;/gi, ':')
    .replace(/[\u0000-\u0020]+/g, '');
  if (!decoded) return false;
  if (/^(?:https?:|mailto:|\/|#|\.\.?\/)/i.test(decoded)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(decoded);
}

export function sanitizeRenderedUrls(html: string): string {
  return html.replace(
    /\s(href|src)="([^"]*)"/gi,
    (attribute, _name: string, value: string) => (isSafeRenderedUrl(value) ? attribute : ''),
  );
}

export function createMarkdownRenderer(
  knownSlugs: ReadonlySet<string>,
  titlesBySlug?: ReadonlyMap<string, string>,
): (markdown: string, locale?: SiteLocale) => string {
  const require = createRequire(import.meta.url);
  const markedPackage = path.join(
    path.dirname(require.resolve(fromRoot('apps/web/package.json'))),
    'node_modules/marked/lib/marked.cjs',
  );
  const { marked, Renderer } = require(markedPackage) as MarkedModule;

  return (markdown: string, locale: SiteLocale = DEFAULT_LOCALE): string => {
    const nonce = randomUUID().replace(/-/g, '');
    const unresolvedPlaceholders: string[] = [];
    const prepared = markdown.replace(wikiLinkPattern(), (full, rawSlug: string) => {
      const slug = rawSlug.trim();
      if (!slug || knownSlugs.has(slug)) return full;
      const expanded = expandWikiLinks(full, () => undefined, { unresolvedHtml: true });
      if (expanded === full) return full;
      const token = `WALKERUNRESOLVED${nonce}N${unresolvedPlaceholders.length}END`;
      unresolvedPlaceholders.push(expanded);
      return token;
    });
    const renderer = new Renderer();
    renderer.html = ({ text }) => escapeHtml(text);
    const expanded = expandWikiLinks(
      prepared,
      (slug) =>
        knownSlugs.has(slug) ? localizePath(`/posts/${encodeURIComponent(slug)}`, locale) : undefined,
      titlesBySlug ? { resolveLabel: (slug) => titlesBySlug.get(slug) } : undefined,
    );
    const rendered = marked.parse(expanded, { gfm: true, breaks: true, renderer });
    if (typeof rendered !== 'string') {
      throw new Error('Markdown renderer unexpectedly returned a Promise');
    }
    let html = sanitizeRenderedUrls(rendered);
    for (let i = 0; i < unresolvedPlaceholders.length; i += 1) {
      html = html.replace(`WALKERUNRESOLVED${nonce}N${i}END`, () => unresolvedPlaceholders[i]!);
    }
    // 页面 <h1> 已由文章主标题占据：正文里的 Markdown 一级标题统一降为 h2，静态 HTML 保持单 H1（与客户端 renderArticleHtml 同语义）。
    return enhanceArticleMediaHtml(demoteBodyHeadings(html), { locale });
  };
}

export function renderMetaTags(
  head: ResolvedPageHead,
  buildMeta?: {
    contentHash?: string;
    buildId?: string;
    gitCommit?: string | null;
  },
): string {
  const canonical = siteAbsoluteUrl(head.canonicalPath);
  const socialImage = head.image || SITE_DEFAULT_IMAGE;
  const ogLocale = LOCALE_META[head.locale].ogLocale;
  const contentHash = buildMeta?.contentHash ?? '';
  const buildId = buildMeta?.buildId ?? '';
  const gitCommit = buildMeta?.gitCommit ?? '';
  const articleMeta = head.type === 'article' && head.articleMeta
    ? [
        head.articleMeta.published ? `<meta property="article:published_time" content="${escapeHtml(head.articleMeta.published)}" />` : '',
        head.articleMeta.modified ? `<meta property="article:modified_time" content="${escapeHtml(head.articleMeta.modified)}" />` : '',
        `<meta property="article:author" content="${escapeHtml(head.articleMeta.authorUrl)}" />`,
        ...head.articleMeta.tags.map((tag) => `<meta property="article:tag" content="${escapeHtml(tag)}" />`),
      ]
        .filter(Boolean)
        .join('\n  ')
    : '';
  const markdownAlternate = head.markdownPath
    ? `<link rel="alternate" type="text/markdown" href="${escapeHtml(siteAbsoluteUrl(head.markdownPath))}" />`
    : '';
  const hrefLangAlternates = head.alternates
    .map((alt) => `<link rel="alternate" hreflang="${escapeHtml(alt.hrefLang)}" href="${escapeHtml(alt.href)}" />`)
    .join('\n  ');

  return `<title>${escapeHtml(head.title)}</title>
  <meta name="description" content="${escapeHtml(head.description)}" />
  ${contentHash ? `<meta name="content-hash" content="${escapeHtml(contentHash)}" />\n  ` : ''}${buildId ? `<meta name="build-id" content="${escapeHtml(buildId)}" />\n  ` : ''}${gitCommit ? `<meta name="git-commit" content="${escapeHtml(gitCommit)}" />\n  ` : ''}
  <meta name="author" content="${escapeHtml(SITE_AUTHOR.name)}" />
  <meta name="robots" content="${head.indexable ? 'index, follow' : 'noindex, follow'}" />
  <link rel="canonical" href="${escapeHtml(canonical)}" />
  ${hrefLangAlternates ? `${hrefLangAlternates}\n  ` : ''}<link rel="alternate" type="application/rss+xml" title="${SITE_NAME} RSS" href="${siteAbsoluteUrl('/rss.xml')}" />
  <link rel="alternate" type="application/feed+json" title="${SITE_NAME} JSON Feed" href="${siteAbsoluteUrl('/feed.json')}" />
  ${markdownAlternate}
  <link rel="describedby" href="${siteAbsoluteUrl('/llms.txt')}" />
  <meta property="og:type" content="${head.type}" />
  <meta property="og:site_name" content="${SITE_NAME}" />
  <meta property="og:locale" content="${escapeHtml(ogLocale)}" />
  <meta property="og:title" content="${escapeHtml(head.title)}" />
  <meta property="og:description" content="${escapeHtml(head.description)}" />
  <meta property="og:url" content="${escapeHtml(canonical)}" />
  <meta property="og:image" content="${escapeHtml(socialImage)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(head.title)}" />
  <meta name="twitter:description" content="${escapeHtml(head.description)}" />
  <meta name="twitter:image" content="${escapeHtml(socialImage)}" />
  ${articleMeta}`;
}

export function renderHtmlPage(
  viteTemplate: string,
  {
    head,
    body,
    schema,
    htmlLang = SITE_LANGUAGE,
    pageData,
  }: { head: string; body: string; schema: unknown; htmlLang?: string; pageData?: unknown },
): string {
  const pageDataScript =
    pageData !== undefined
      ? `\n  <script id="__WALKER_PAGE_DATA__" type="application/json">${escapeJsonForHtml(pageData)}</script>`
      : '';
  let html = viteTemplate
    .replace(/\s*<title>[\s\S]*?<\/title>/i, '')
    .replace(
      '</head>',
      `  ${head}\n  <script id="site-json-ld" type="application/ld+json">${escapeJsonForHtml(schema)}</script>${pageDataScript}\n</head>`,
    )
    .replace('<div id="root"></div>', `<div id="root">${body}</div>`);

  if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b[^>]*>/i, `<html lang="${escapeHtml(htmlLang)}">`);
  }
  return html;
}

export function writeHtmlRoute(distDir: string, pathname: string, html: string): void {
  if (pathname === '/') {
    fs.writeFileSync(path.join(distDir, 'index.html'), html, 'utf8');
    return;
  }
  const directory = path.join(distDir, pathname.replace(/^\//, ''));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'index.html'), html, 'utf8');
}
