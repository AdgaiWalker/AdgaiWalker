import fs from 'node:fs';
import {
  ARTICLE_VERSION_PERMANENCE_NOTE,
  articleCurrentPath,
  articleHistoryLabel,
  articleHistorySummary,
  articleVersionListPath,
  articleVersionPath,
  getBrowseItems,
  isBrowsePostType,
  isSubstantiallyRevised,
  sortSeriesMembers,
  stripFrontmatterBlock,
  type GeneratedContentItem,
  type ProjectedArticleVersion,
} from '@walker/shared/content';
import { deriveRelatedSlugs } from '@walker/shared/graph';
import {
  buildAlternateLinks,
  buildBlogPostingJsonLdGraph,
  buildCommonJsonLdNodes,
  DEFAULT_LOCALE,
  LOCALE_META,
  localizePath,
  resolveSiteAssetUrl,
  SECONDARY_LOCALES,
  wrapJsonLdGraph,
  type SiteLocale,
} from '@walker/shared/i18n';
import type {
  PrecomputedArticleVersionsShard,
  PrecomputedPostShard,
  WalkerPageDataIsland,
} from '../../apps/web/src/shared/precomputed-types';
import { articleVersionShardJsonPath, postShardJsonPath } from './paths';
import { AUTHOR } from './site';
import {
  displayDate,
  escapeHtml,
  renderHtmlPage,
  renderMetaTags,
  safeDate,
  writeHtmlRoute,
  type PrerenderContext,
} from './prerender-html';

function resolveVersionTitle(version: ProjectedArticleVersion, fallbackSlug: string): string {
  const maybeTitle = version.title;
  return typeof maybeTitle === 'string' && maybeTitle.trim() ? maybeTitle.trim() : fallbackSlug;
}

function readJsonShard<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** 对全部 publicItems（含 wise 与 tool）输出独立静态详情页与 `<meta name="content-hash">`。 */
export function prerenderArticlePages(ctx: PrerenderContext): void {
  const {
    distDir,
    viteTemplate,
    publicItems,
    allBySlug,
    translationsByLocale,
    articleVersions,
    buildId,
    gitCommit,
    contentHashesBySlug,
    renderMarkdown,
  } = ctx;

  const browseItems = getBrowseItems(publicItems);

  for (const doc of publicItems) {
    const isBrowse = isBrowsePostType(doc.type);
    const pathname = articleCurrentPath(doc.slug);
    const contentHash = contentHashesBySlug.get(doc.slug) || '';
    const published = safeDate(doc.date);
    const revised = isSubstantiallyRevised(doc);
    const modified = safeDate(doc.revisedAt || doc.updated || doc.date) || published;
    const authorName = doc.author || AUTHOR.name;
    const image = resolveSiteAssetUrl(doc.image);
    const articleHtml = renderMarkdown(doc.body);
    const related = deriveRelatedSlugs(publicItems, doc.slug)
      .map((slug) => allBySlug.get(slug))
      .filter((item): item is GeneratedContentItem => Boolean(item));
    const resources = doc.resources.filter((resource) => resource.url);
    const historyLabel = articleHistoryLabel(articleVersions[doc.slug]?.length ?? 0);
    const seriesName = doc.series.trim();
    const seriesItems = seriesName
      ? sortSeriesMembers(browseItems.filter((item) => item.series.trim() === seriesName))
      : [];
    const seriesIndex = seriesItems.findIndex((item) => item.slug === doc.slug);
    const seriesKicker =
      seriesItems.length >= 2 && seriesIndex >= 0
        ? `<p class="kicker"><a href="/posts?series=${escapeHtml(encodeURIComponent(seriesName))}">${escapeHtml(seriesName)} ${seriesIndex + 1}/${seriesItems.length}</a></p>`
        : '';
    const historyPath = articleVersionListPath(doc.slug);
    const revisedMeta = revised
      ? ` · <time datetime="${escapeHtml(safeDate(doc.revisedAt))}">修订 ${escapeHtml(displayDate(doc.revisedAt))}</time>${historyLabel ? ` · <a href="${escapeHtml(historyPath)}">${escapeHtml(historyLabel)}</a>` : ''}`
      : historyLabel
        ? ` · <a href="${escapeHtml(historyPath)}">${escapeHtml(historyLabel)}</a>`
        : '';
    const visiblePolicy = doc.aiUsePolicy.readable
      ? `<aside aria-label="AI 使用说明"><p>AI 使用：可读取${doc.aiUsePolicy.citable ? ' · 可引用' : ' · 不可引用'}${doc.aiUsePolicy.actionable ? ' · 可转为行动步骤' : ''}。${doc.aiUsePolicy.reason ? ` ${escapeHtml(doc.aiUsePolicy.reason)}` : ''}</p></aside>`
      : '';
    const articleBody = `<main data-pagefind-body>
    <nav aria-label="面包屑"><a href="/">Walker</a> / <a href="/posts">文章</a></nav>
    <article>
      <header data-content-hash="${escapeHtml(contentHash)}">
        ${seriesKicker}
        <h1>${escapeHtml(doc.title)}</h1>
        <p>作者：<a href="/me">${escapeHtml(authorName)}</a> · <time datetime="${escapeHtml(published)}">发布 ${escapeHtml(displayDate(doc.date))}</time>${revisedMeta}</p>
        <p>${escapeHtml(doc.summary)}</p>
        ${doc.tags.length ? `<p>标签：${doc.tags.map(escapeHtml).join('、')}</p>` : ''}
      </header>
      <div class="prose-md">${articleHtml}</div>
      ${visiblePolicy}
      ${resources.length ? `<section><h2>来源与延伸资源</h2><ul>${resources.map((resource) => `<li><a href="${escapeHtml(resource.url)}">${escapeHtml(resource.name)}</a>${resource.description ? ` — ${escapeHtml(resource.description)}` : ''}</li>`).join('')}</ul></section>` : ''}
      ${related.length ? `<section><h2>相关内容</h2><ul>${related.map((item) => `<li><a href="/posts/${encodeURIComponent(item.slug)}">${escapeHtml(item.title)}</a></li>`).join('')}</ul></section>` : ''}
    </article>
  </main>`;

    const availableLocales: SiteLocale[] = [DEFAULT_LOCALE];
    for (const secLocale of SECONDARY_LOCALES) {
      if (translationsByLocale.get(secLocale)?.has(doc.slug)) {
        availableLocales.push(secLocale);
      }
    }
    const alternates = availableLocales.length > 1 ? buildAlternateLinks(pathname, availableLocales) : [];

    const postShard = readJsonShard<PrecomputedPostShard>(postShardJsonPath(doc.slug));
    const zhPageData: WalkerPageDataIsland | undefined = postShard
      ? { kind: 'post', slug: doc.slug, locale: DEFAULT_LOCALE, data: postShard }
      : undefined;

    writeHtmlRoute(
      distDir,
      pathname,
      renderHtmlPage(viteTemplate, {
        htmlLang: LOCALE_META[DEFAULT_LOCALE].htmlLang,
        head: renderMetaTags({
          title: `${doc.title} · Walker`,
          description: doc.summary,
          pathname,
          type: 'article',
          image,
          published,
          modified,
          tags: doc.tags,
          indexable: isBrowse,
          markdownPath: isBrowse && doc.aiUsePolicy.readable ? `${pathname}/index.md` : '',
          contentHash,
          buildId,
          gitCommit,
          locale: DEFAULT_LOCALE,
          alternates,
        }),
        body: articleBody,
        pageData: zhPageData,
        schema: buildBlogPostingJsonLdGraph({
          pathname,
          browsePath: '/posts',
          title: doc.title,
          summary: doc.summary,
          published,
          modified,
          authorName,
          image,
          section: doc.series || doc.domain || doc.type,
          tags: doc.tags,
          locale: DEFAULT_LOCALE,
        }),
      }),
    );

    // 次级语言文章页预渲染：有译文则独立可索引 + hreflang；无译文则回退中文并把 canonical 指回主文防重复收录
    for (const secLocale of SECONDARY_LOCALES) {
      const trMap = translationsByLocale.get(secLocale);
      const tr = trMap?.get(doc.slug);
      const hasTranslation = Boolean(tr);
      const locPath = localizePath(pathname, secLocale);
      const locBrowse = localizePath('/posts', secLocale);
      const locTitle = tr?.title || doc.title;
      const locSummary = tr?.summary || doc.summary;
      const locModified = safeDate(tr?.updated || doc.revisedAt || doc.updated || doc.date) || published;
      const locArticleHtml = hasTranslation
        ? renderMarkdown(tr!.body, secLocale)
        : articleHtml;
      const fallbackBanner = hasTranslation
        ? ''
        : `<aside class="translation-fallback" aria-label="Language notice"><p>This essay has not been translated into English yet. Showing the original Chinese below.</p></aside>`;
      const proseAttr = hasTranslation ? 'class="prose-md"' : `class="prose-md" lang="${LOCALE_META[DEFAULT_LOCALE].htmlLang}"`;
      const locBody = `<main${hasTranslation ? ' data-pagefind-body' : ''}>
    <nav aria-label="Breadcrumb"><a href="${localizePath('/', secLocale)}">Walker</a> / <a href="${locBrowse}">Essays</a></nav>
    <article>
      <header data-content-hash="${escapeHtml(contentHash)}">
        <h1>${escapeHtml(locTitle)}</h1>
        <p>By <a href="${localizePath('/me', secLocale)}">${escapeHtml(authorName)}</a> · <time datetime="${escapeHtml(published)}">${escapeHtml(displayDate(doc.date))}</time></p>
        <p>${escapeHtml(locSummary)}</p>
      </header>
      ${fallbackBanner}
      <div ${proseAttr}>${locArticleHtml}</div>
      ${related.length ? `<section><h2>Related</h2><ul>${related.map((item) => `<li><a href="${localizePath(`/posts/${encodeURIComponent(item.slug)}`, secLocale)}">${escapeHtml(trMap?.get(item.slug)?.title || item.title)}</a></li>`).join('')}</ul></section>` : ''}
    </article>
  </main>`;

      const locPageData: WalkerPageDataIsland | undefined = postShard
        ? { kind: 'post', slug: doc.slug, locale: secLocale, data: postShard }
        : undefined;

      writeHtmlRoute(
        distDir,
        locPath,
        renderHtmlPage(viteTemplate, {
          htmlLang: LOCALE_META[secLocale].htmlLang,
          head: renderMetaTags({
            title: `${locTitle} · Walker`,
            description: locSummary,
            pathname: locPath,
            canonicalPath: hasTranslation ? locPath : pathname,
            type: 'article',
            image,
            published,
            modified: locModified,
            tags: doc.tags,
            indexable: hasTranslation && isBrowse,
            contentHash,
            buildId,
            gitCommit,
            locale: secLocale,
            alternates: hasTranslation ? alternates : [],
          }),
          body: locBody,
          pageData: locPageData,
          schema: buildBlogPostingJsonLdGraph({
            pathname: hasTranslation ? locPath : pathname,
            browsePath: locBrowse,
            browseLabel: 'Essays',
            title: locTitle,
            summary: locSummary,
            published,
            modified: locModified,
            authorName,
            image,
            section: doc.series || doc.domain || doc.type,
            tags: doc.tags,
            locale: secLocale,
            contentLanguage: hasTranslation ? LOCALE_META[secLocale].htmlLang : LOCALE_META[DEFAULT_LOCALE].htmlLang,
          }),
        }),
      );
    }
  }
}

/** 预渲染文章公开演进史列表与各不可变历史版本静态页面（canonical 一律指向当前版）。 */
export function prerenderArticleVersionPages(ctx: PrerenderContext): void {
  const { distDir, viteTemplate, allBySlug, articleVersions, renderMarkdown } = ctx;
  for (const [versionSlug, versionList] of Object.entries(articleVersions)) {
    if (versionList.length === 0) continue;
    const versionDoc = allBySlug.get(versionSlug);
    const isRemoved = !versionDoc;
    const latestVersion = versionList[versionList.length - 1]!;
    const docTitle = versionDoc?.title || resolveVersionTitle(latestVersion, versionSlug);
    const docSummary = versionDoc?.summary || `${docTitle} 的历史归档版本`;
    const currentPath = articleCurrentPath(versionSlug);
    const historyPath = articleVersionListPath(versionSlug);
    const firstAt = versionList[0]!.publishedAt;
    const latestAt = latestVersion.publishedAt;
    const breadcrumbCurrent = isRemoved
      ? escapeHtml(docTitle)
      : `<a href="${escapeHtml(currentPath)}">${escapeHtml(docTitle)}</a>`;
    const archivedNoteHtml = isRemoved
      ? '<p>原文章已下架，本历史版本按公开承诺永久保留。</p>'
      : '';
    const historyBody = `<main>
    <nav aria-label="面包屑"><a href="/">Walker</a> / <a href="/posts">文章</a> / ${breadcrumbCurrent}</nav>
    <header><h1>版本历史 · ${escapeHtml(docTitle)}</h1>
    ${archivedNoteHtml}
    <p>${escapeHtml(
      versionList.length > 1
        ? articleHistorySummary({ count: versionList.length, firstPublishedAt: firstAt, latestPublishedAt: latestAt })
        : '本文只有一个公开版本——首版就是当前版，没有更早的内容可看。',
    )}</p></header>
    <ol>${[...versionList]
      .reverse()
      .map(
        (v) =>
          `<li><a href="${escapeHtml(articleVersionPath(versionSlug, v.version))}"><strong>v${v.version}</strong></a> · <time datetime="${escapeHtml(v.publishedAt)}">${escapeHtml(v.publishedAt.slice(0, 10))}</time><p>${escapeHtml(v.note)}</p></li>`,
      )
      .join('')}</ol>
    <p>${isRemoved ? '<a href="/posts">回到文章目录</a>' : `<a href="${escapeHtml(currentPath)}">回到当前版本</a>`}</p>
  </main>`;
    const versionsShard = readJsonShard<PrecomputedArticleVersionsShard>(
      articleVersionShardJsonPath(versionSlug),
    );
    const historyPageData: WalkerPageDataIsland | undefined = versionsShard
      ? { kind: 'versions', slug: versionSlug, data: versionsShard }
      : undefined;

    writeHtmlRoute(
      distDir,
      historyPath,
      renderHtmlPage(viteTemplate, {
        head: renderMetaTags({
          title: `版本历史 · ${docTitle} · Walker`,
          description: `${docTitle} 的公开版本演进史，共 ${versionList.length} 个版本`,
          pathname: historyPath,
          canonicalPath: isRemoved ? historyPath : currentPath,
          indexable: !isRemoved,
        }),
        body: historyBody,
        pageData: historyPageData,
        schema: wrapJsonLdGraph(buildCommonJsonLdNodes(historyPath, `版本历史 · ${docTitle}`, docSummary)),
      }),
    );

    for (const v of versionList) {
      const versionPath = articleVersionPath(versionSlug, v.version);
      const vTitle = isRemoved ? resolveVersionTitle(v, docTitle) : docTitle;
      const versionHtml = renderMarkdown(stripFrontmatterBlock(v.body));
      const versionBody = `<main>
      <nav aria-label="面包屑"><a href="/">Walker</a> / <a href="/posts">文章</a> / ${breadcrumbCurrent} / <a href="${escapeHtml(historyPath)}">版本历史</a></nav>
      <article>
        <header>
          <h1>${escapeHtml(vTitle)} <small>v${v.version}</small></h1>
          <p>发布于 <time datetime="${escapeHtml(v.publishedAt)}">${escapeHtml(displayDate(v.publishedAt))}</time></p>
          ${isRemoved ? '<p>原文章已下架，本历史版本按公开承诺永久保留。</p>' : `<p>这是历史版本，内容可能已过时；<a href="${escapeHtml(currentPath)}">当前版本见这里</a>。</p>`}
          <p>变更说明：${escapeHtml(v.note)}</p>
        </header>
        <div class="prose-md">${versionHtml}</div>
        <footer><p>${escapeHtml(ARTICLE_VERSION_PERMANENCE_NOTE)}</p>
        <p><a href="${escapeHtml(historyPath)}">查看全部 ${versionList.length} 个版本</a> · ${isRemoved ? '<a href="/posts">文章目录</a>' : `<a href="${escapeHtml(currentPath)}">当前版本</a>`}</p></footer>
      </article>
    </main>`;
      const versionPageData: WalkerPageDataIsland | undefined = versionsShard
        ? { kind: 'versions', slug: versionSlug, version: v.version, data: versionsShard }
        : undefined;
      writeHtmlRoute(
        distDir,
        versionPath,
        renderHtmlPage(viteTemplate, {
          head: renderMetaTags({
            title: `${vTitle} v${v.version} · Walker`,
            description: `${vTitle} 的历史版本 v${v.version}（发布于 ${v.publishedAt.slice(0, 10)}）`,
            pathname: versionPath,
            canonicalPath: isRemoved ? versionPath : currentPath,
            indexable: !isRemoved,
          }),
          body: versionBody,
          pageData: versionPageData,
          schema: wrapJsonLdGraph(buildCommonJsonLdNodes(versionPath, `${vTitle} v${v.version}`, docSummary)),
        }),
      );
    }
  }
}
