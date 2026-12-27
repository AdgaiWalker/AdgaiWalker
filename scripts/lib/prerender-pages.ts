import fs from 'node:fs';
import {
  getChapterById,
  groupByChapter,
  type GeneratedContentItem,
} from '@walker/shared/content';
import type { KnowledgeGraph } from '@walker/shared/graph';
import {
  buildAlternateLinks,
  buildCollectionJsonLdNode,
  buildCommonJsonLdNodes,
  buildProfilePageJsonLdNode,
  DEFAULT_LOCALE,
  getSiteRouteMetadata,
  LOCALE_META,
  localizePath,
  SUPPORTED_LOCALES,
  wrapJsonLdGraph,
  type GeneratedTranslationItem,
  type SiteLocale,
} from '@walker/shared/i18n';
import { buildGraphOutline } from '../../apps/web/src/shared/graph-outline';
import { WEB_ROUTES } from '../../apps/web/src/shared/routes';
import {
  collectReadablePublicSlugs,
  getHomeWorkSections,
  getProfile,
  PROFILE,
  resolveWorkEntry,
  STUDIO_SITE_URL,
  type WorkEntry,
} from '../../apps/web/src/data/profile';
import { graphJsonPath } from './paths';
import { AUTHOR, SPA_SHELL_ROUTES, absoluteUrl } from './site';
import {
  displayDate,
  escapeHtml,
  renderHtmlPage,
  renderMetaTags,
  safeDate,
  writeHtmlRoute,
  type PrerenderContext,
} from './prerender-html';

/** 首页主张：React 首页与预渲染首帧同源（verify-geo 用它判断 SPA 壳是否误吐首页）。 */
export const HOMEPAGE_HEADLINE = PROFILE.greeting;

const postHref = (slug: string, locale: SiteLocale) =>
  localizePath(`/posts/${encodeURIComponent(slug)}`, locale);

function getTranslationMap(
  ctx: PrerenderContext,
  locale: SiteLocale,
): ReadonlyMap<string, GeneratedTranslationItem> | undefined {
  return locale === DEFAULT_LOCALE ? undefined : ctx.translationsByLocale.get(locale);
}

function localizedTitle(
  doc: { slug: string; title: string },
  translations?: ReadonlyMap<string, GeneratedTranslationItem>,
): string {
  return translations?.get(doc.slug)?.title || doc.title;
}

function localizedSummary(
  doc: { slug: string; summary: string },
  translations?: ReadonlyMap<string, GeneratedTranslationItem>,
): string {
  return translations?.get(doc.slug)?.summary || doc.summary;
}

function chapterLists(
  docs: GeneratedContentItem[],
  withSummary: boolean,
  locale: SiteLocale,
  translations?: ReadonlyMap<string, GeneratedTranslationItem>,
): string {
  return groupByChapter(docs).map(({ chapter, items }) => {
    const localized = getChapterById(chapter.id, locale);
    const list = items
      .map((doc) => {
        const title = localizedTitle(doc, translations);
        const summary = localizedSummary(doc, translations);
        return `<li><a href="${postHref(doc.slug, locale)}">${escapeHtml(title)}</a>${
          withSummary && summary ? ` — ${escapeHtml(summary)}` : ''
        } <time datetime="${escapeHtml(safeDate(doc.date))}">${escapeHtml(displayDate(doc.date))}</time></li>`;
      })
      .join('');
    return `<section id="${localized.id}" aria-labelledby="ch-${localized.id}">
    <h2 id="ch-${localized.id}">${localized.no} ${escapeHtml(localized.label)}</h2>
    <p>${escapeHtml(localized.dek)}</p>
    <ul>${list}</ul>
  </section>`;
  }).join('\n  ');
}

function renderHomepage(ctx: PrerenderContext, locale: SiteLocale): void {
  const { distDir, viteTemplate, docs } = ctx;
  const pathname = localizePath('/', locale);
  const home = getSiteRouteMetadata('/', locale)!;
  const profile = getProfile(locale);
  const translations = getTranslationMap(ctx, locale);
  const isEn = locale === 'en';
  const navHtml = isEn
    ? `<nav aria-label="Site">
      <a href="${localizePath('/me', locale)}">About</a> · <a href="${STUDIO_SITE_URL}">My studio</a> · <a href="${localizePath('/#work', locale)}">Work</a> · <a href="${localizePath('/posts', locale)}">Essays</a> · <a href="${localizePath(WEB_ROUTES.graph, locale)}">Graph</a> · <a href="${localizePath('/tools', locale)}">Ask</a>
    </nav>`
    : `<nav aria-label="站点">
      <a href="/me">关于</a> · <a href="${STUDIO_SITE_URL}">我的工作室</a> · <a href="/#work">作品</a> · <a href="/posts">文章</a> · <a href="${WEB_ROUTES.graph}">脉络</a> · <a href="/tools">问</a>
    </nav>`;

  const readableSlugs = collectReadablePublicSlugs(docs);
  const { featured: featuredWork } = getHomeWorkSections(locale, { readableSlugs });
  const workHtml = `<section id="work" aria-labelledby="sec-work">
    <h2 id="sec-work">${isEn ? 'Work' : '作品'}</h2>
    <ul>${featuredWork
      .map((entry) => {
        const href = entry.slug ? postHref(entry.slug, locale) : entry.link;
        const title = href
          ? `<a href="${escapeHtml(href)}">${escapeHtml(entry.name)}</a>`
          : escapeHtml(entry.name);
        return `<li>${title}${entry.years ? ` (${escapeHtml(entry.years)})` : ''} — ${escapeHtml(entry.story)}</li>`;
      })
      .join('')}</ul>
  </section>`;

  const body = `<main${isEn ? '' : ' data-pagefind-body'}>
  <header>
    <h1>${escapeHtml(profile.greeting)}</h1>
    ${profile.intro.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n    ')}
    ${navHtml}
  </header>
  ${workHtml}
  ${chapterLists(docs, false, locale, translations)}
</main>`;
  writeHtmlRoute(
    distDir,
    pathname,
    renderHtmlPage(viteTemplate, {
      htmlLang: LOCALE_META[locale].htmlLang,
      head: renderMetaTags({
        title: home.title,
        description: home.description,
        pathname,
        locale,
        alternates: buildAlternateLinks('/'),
      }),
      body,
      schema: wrapJsonLdGraph(buildCommonJsonLdNodes(pathname, home.title, home.description, locale)),
    }),
  );
}

function renderPostsIndex(ctx: PrerenderContext, locale: SiteLocale): void {
  const { distDir, viteTemplate, docs } = ctx;
  const pathname = localizePath('/posts', locale);
  const meta = getSiteRouteMetadata('/posts', locale)!;
  const translations = getTranslationMap(ctx, locale);
  const isEn = locale === 'en';
  const body = `<main${isEn ? '' : ' data-pagefind-body'}>
  <header><h1>${isEn ? 'Essays' : '文章'}</h1><p>${escapeHtml(meta.description)}</p></header>
  ${chapterLists(docs, true, locale, translations)}
  <p><a href="${localizePath(WEB_ROUTES.graph, locale)}">${isEn ? 'Explore how these essays connect (Graph)' : '看文章之间怎么连在一起（脉络）'}</a></p>
</main>`;
  writeHtmlRoute(
    distDir,
    pathname,
    renderHtmlPage(viteTemplate, {
      htmlLang: LOCALE_META[locale].htmlLang,
      head: renderMetaTags({
        title: meta.title,
        description: meta.description,
        pathname,
        locale,
        alternates: buildAlternateLinks('/posts'),
      }),
      body,
      schema: wrapJsonLdGraph([
        ...buildCommonJsonLdNodes(pathname, meta.title, meta.description, locale),
        buildCollectionJsonLdNode({
          pathname,
          title: meta.title,
          description: meta.description,
          items: docs.map((doc) => ({
            url: absoluteUrl(postHref(doc.slug, locale)),
            name: localizedTitle(doc, translations),
          })),
        }),
      ]),
    }),
  );
}

function renderGraph(ctx: PrerenderContext, locale: SiteLocale): void {
  const { distDir, viteTemplate } = ctx;
  const pathname = localizePath(WEB_ROUTES.graph, locale);
  const graphMeta = getSiteRouteMetadata(WEB_ROUTES.graph, locale)!;
  const translations = getTranslationMap(ctx, locale);
  const isEn = locale === 'en';
  // canvas 对爬虫不可见，故 /graph 的静态正文必须是同源的语义化清单。
  const knowledgeGraph = JSON.parse(fs.readFileSync(graphJsonPath, 'utf8')) as KnowledgeGraph;
  const outline = buildGraphOutline(knowledgeGraph);
  const graphBody = `<main${isEn ? '' : ' data-pagefind-body'}>
  <header>
    <h1>${isEn ? 'Graph' : '脉络'}</h1>
    <p>${escapeHtml(graphMeta.description)}</p>
    <p>${isEn
      ? `${outline.entries.length} essays · ${outline.linkCount} in-body links · ${outline.isolated.length} unconnected`
      : `${outline.entries.length} 篇文章 · ${outline.linkCount} 条正文互引 · ${outline.isolated.length} 篇还没连上`}</p>
  </header>
  <section>
    <h2>${isEn ? 'Cross-references' : '互引关系'}</h2>
    <ol>${outline.entries
      .map((entry) => {
        const entryTitle = localizedTitle(entry, translations);
        const links = entry.links
          .map((link) => (
            link.resolved
              ? `<a href="${postHref(link.slug, locale)}">${escapeHtml(localizedTitle(link, translations))}</a>`
              : `<span>${escapeHtml(link.slug)}${isEn ? ' (not yet written)' : '（尚不存在）'}</span>`
          ))
          .join(isEn ? ', ' : '、');
        return `<li><article id="${escapeHtml(entry.slug)}"><h3><a href="${postHref(entry.slug, locale)}">${escapeHtml(entryTitle)}</a></h3>${links ? `<p>${isEn ? 'Cites: ' : '引用：'}${links}</p>` : `<p>${isEn ? 'No outgoing citations yet' : '还没有引用任何文章'}</p>`}</article></li>`;
      })
      .join('')}</ol>
  </section>
  <section>
    <h2>${isEn ? `Unconnected (${outline.isolated.length})` : `还没连上（${outline.isolated.length} 篇）`}</h2>
    <ul>${outline.isolated.map((entry) => `<li><a href="${postHref(entry.slug, locale)}">${escapeHtml(localizedTitle(entry, translations))}</a></li>`).join('')}</ul>
  </section>
  <p><a href="${localizePath('/posts', locale)}">${isEn ? 'Browse all essays' : '查看全部文章'}</a></p>
</main>`;
  writeHtmlRoute(
    distDir,
    pathname,
    renderHtmlPage(viteTemplate, {
      htmlLang: LOCALE_META[locale].htmlLang,
      head: renderMetaTags({
        title: graphMeta.title,
        description: graphMeta.description,
        pathname,
        locale,
        alternates: buildAlternateLinks(WEB_ROUTES.graph),
      }),
      body: graphBody,
      schema: wrapJsonLdGraph([
        ...buildCommonJsonLdNodes(pathname, graphMeta.title, graphMeta.description, locale),
        buildCollectionJsonLdNode({
          pathname,
          title: graphMeta.title,
          description: graphMeta.description,
          items: outline.entries.map((entry) => ({
            url: absoluteUrl(postHref(entry.slug, locale)),
            name: localizedTitle(entry, translations),
          })),
        }),
      ]),
    }),
  );
}

function renderMe(ctx: PrerenderContext, locale: SiteLocale): void {
  const { distDir, viteTemplate } = ctx;
  const pathname = localizePath('/me', locale);
  const meMeta = getSiteRouteMetadata('/me', locale)!;
  const profile = getProfile(locale);
  const isEn = locale === 'en';
  const readableSlugs = collectReadablePublicSlugs(ctx.docs);
  const rawStudio = profile.work.find((entry) => entry.id === 'cuspnow');
  const studio = rawStudio ? resolveWorkEntry(rawStudio, { readableSlugs }) : undefined;
  const { featured: coreWorks, more } = getHomeWorkSections(locale, { readableSlugs });
  const sideWorks = more.filter(
    (entry) => !entry.isPrivate && Boolean(entry.slug || entry.link) && entry.id !== 'xyzidea',
  );
  const renderWorkLink = (entry: WorkEntry): string => {
    const href = entry.slug ? postHref(entry.slug, locale) : entry.link;
    return href
      ? `<a href="${escapeHtml(href)}">${escapeHtml(entry.name)}</a>`
      : escapeHtml(entry.name);
  };
  const aboutLinkHtml = readableSlugs.has(profile.aboutLink.slug)
    ? `<a href="${postHref(profile.aboutLink.slug, locale)}">${escapeHtml(profile.aboutLink.title)}</a>`
    : escapeHtml(profile.aboutLink.title);
  const studioHtml = studio
    ? renderWorkLink(studio)
    : `<a href="${STUDIO_SITE_URL}">${isEn ? 'CuspNow Studio' : '未然界域'}</a>`;
  const coreListHtml = `<ul>${coreWorks
    .map((entry) => `<li>${renderWorkLink(entry)}${entry.years ? ` (${escapeHtml(entry.years)})` : ''} — ${escapeHtml(entry.story)}</li>`)
    .join('')}</ul>`;
  const sideListHtml = sideWorks.length > 0
    ? `<ul>${sideWorks
        .map((entry) => `<li>${renderWorkLink(entry)}${entry.years ? ` (${escapeHtml(entry.years)})` : ''} — ${escapeHtml(entry.story)}</li>`)
        .join('')}</ul>`
    : '';
  const body = isEn
    ? `<main><article><h1>About</h1>${profile.aboutLead.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}<p>Latest notes on human-AI division of labor and physical setups: ${aboutLinkHtml}.</p><section aria-labelledby="me-work"><h2 id="me-work">What I'm working on</h2><p>Studio: ${studioHtml}</p>${coreListHtml}${sideListHtml}</section><p><a href="${localizePath('/posts', locale)}">Browse all essays</a> · <a href="${localizePath('/tools', locale)}">Ask a question</a></p></article></main>`
    : `<main data-pagefind-body><article><h1>关于我</h1>${profile.aboutLead.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}<p>关于人机分工与物理载体的最新想法，记在《${aboutLinkHtml}》里。</p><section aria-labelledby="me-work"><h2 id="me-work">我做的事</h2><p>工作室：${studioHtml}</p>${coreListHtml}${sideListHtml}</section><p><a href="${localizePath('/posts', locale)}">全部文章</a> · <a href="${localizePath('/tools', locale)}">问一步</a></p></article></main>`;

  writeHtmlRoute(
    distDir,
    pathname,
    renderHtmlPage(viteTemplate, {
      htmlLang: LOCALE_META[locale].htmlLang,
      head: renderMetaTags({
        title: meMeta.title,
        description: meMeta.description,
        pathname,
        type: 'profile',
        image: AUTHOR.image,
        locale,
        alternates: buildAlternateLinks('/me'),
      }),
      body,
      schema: wrapJsonLdGraph([
        ...buildCommonJsonLdNodes(pathname, meMeta.title, meMeta.description, locale),
        buildProfilePageJsonLdNode(pathname, meMeta.title),
      ]),
    }),
  );
}

/** 预渲染中/英首页、文章目录、脉络、关于与 SPA 独立壳层路由。 */
export function prerenderStaticPages(ctx: PrerenderContext): void {
  for (const locale of SUPPORTED_LOCALES) {
    renderHomepage(ctx, locale);
    renderPostsIndex(ctx, locale);
    renderGraph(ctx, locale);
    renderMe(ctx, locale);
    for (const route of SPA_SHELL_ROUTES) {
      const meta = getSiteRouteMetadata(route.pathname, locale) ?? route;
      const pathname = localizePath(route.pathname, locale);
      writeHtmlRoute(
        ctx.distDir,
        pathname,
        renderHtmlPage(ctx.viteTemplate, {
          htmlLang: LOCALE_META[locale].htmlLang,
          head: renderMetaTags({
            title: meta.title,
            description: meta.description,
            pathname,
            indexable: false,
            locale,
            alternates: buildAlternateLinks(route.pathname),
          }),
          body: `<main><header><h1>${escapeHtml(meta.heading ?? meta.title)}</h1><p>${escapeHtml(meta.description)}</p></header></main>`,
          schema: wrapJsonLdGraph(buildCommonJsonLdNodes(pathname, meta.title, meta.description, locale)),
        }),
      );
    }
  }
}
