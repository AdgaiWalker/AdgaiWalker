import { randomUUID } from 'node:crypto';
import { expandWikiLinks, isBrowsePostType, wikiLinkPattern } from '../../packages/shared/src/content';
import { deriveRelatedSlugs } from '../../packages/shared/src/graph';
import { isSubstantiallyRevised } from '../../packages/shared/src/post-chrono';
import { sortSeriesMembers } from '../../packages/shared/src/series';
import {
  articleHistoryLabel,
  articleHistorySummary,
  stripFrontmatterBlock,
} from '../../packages/shared/src/article-version';
import {
  buildBlogPostingJsonLdGraph,
  buildCommonJsonLdNodes,
  resolveSiteAssetUrl,
  wrapJsonLdGraph,
} from '../../packages/shared/src/site-identity';
import { getBrowseItems, type GeneratedContentItem } from './content-model';
import { AUTHOR } from './site';
import {
  displayDate,
  escapeHtml,
  renderHtmlPage,
  renderMetaTags,
  safeDate,
  writeHtmlRoute,
  type ArticleVersionSnapshot,
  type PrerenderContext,
} from './prerender-html';

function resolveVersionTitle(version: ArticleVersionSnapshot, fallbackSlug: string): string {
  const maybeTitle = (version as ArticleVersionSnapshot & { title?: string }).title;
  return typeof maybeTitle === 'string' && maybeTitle.trim() ? maybeTitle.trim() : fallbackSlug;
}

/**
 * 预渲染专用 Markdown 渲染：透传 unresolvedHtml 语义输出 `<span class="wikilink-unresolved" title="待写词条">...</span>`，
 * 同时保留 `ctx.renderMarkdown` 对原始 HTML 的转义与 URL 消毒。
 */
function renderArticleMarkdown(ctx: PrerenderContext, markdown: string): string {
  const nonce = randomUUID().replace(/-/g, '');
  const replacements: string[] = [];
  const prepared = markdown.replace(wikiLinkPattern(), (full, rawSlug: string) => {
    const slug = rawSlug.trim();
    if (!slug || ctx.allBySlug.has(slug)) return full;
    const expanded = expandWikiLinks(full, () => undefined, { unresolvedHtml: true });
    if (expanded === full) return full;
    const token = `WALKERUNRESOLVED${nonce}N${replacements.length}END`;
    replacements.push(expanded);
    return token;
  });
  let html = ctx.renderMarkdown(prepared);
  for (let i = 0; i < replacements.length; i += 1) {
    html = html.replace(`WALKERUNRESOLVED${nonce}N${i}END`, () => replacements[i]!);
  }
  return html;
}

/** 对全部 publicItems（含 wise 与 tool）输出独立静态详情页与 `<meta name="content-hash">`。 */
export function prerenderArticlePages(ctx: PrerenderContext): void {
  const {
    distDir,
    viteTemplate,
    publicItems,
    allBySlug,
    articleVersions,
    buildId,
    gitCommit,
    contentHashesBySlug,
    renderMarkdown,
  } = ctx;

  const browseItems = getBrowseItems(publicItems);

  for (const doc of publicItems) {
    const isBrowse = isBrowsePostType(doc.type);
    const pathname = `/posts/${encodeURIComponent(doc.slug)}`;
    const contentHash = contentHashesBySlug.get(doc.slug) || '';
    const published = safeDate(doc.date);
    const revised = isSubstantiallyRevised(doc);
    const modified = safeDate(doc.revisedAt || doc.updated || doc.date) || published;
    const authorName = doc.author || AUTHOR.name;
    const image = resolveSiteAssetUrl(doc.image);
    const articleHtml = renderArticleMarkdown(ctx, doc.body);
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
    const revisedMeta = revised
      ? ` · <time datetime="${escapeHtml(safeDate(doc.revisedAt))}">修订 ${escapeHtml(displayDate(doc.revisedAt))}</time>${historyLabel ? ` · <a href="${escapeHtml(`${pathname}/history`)}">${escapeHtml(historyLabel)}</a>` : ''}`
      : historyLabel
        ? ` · <a href="${escapeHtml(`${pathname}/history`)}">${escapeHtml(historyLabel)}</a>`
        : '';
    const visiblePolicy = doc.aiUsePolicy.readable
      ? `<aside aria-label="AI 使用说明"><p>AI 使用：可读取${doc.aiUsePolicy.citable ? ' · 可引用' : ' · 不可引用'}${doc.aiUsePolicy.actionable ? ' · 可转为行动步骤' : ''}。${doc.aiUsePolicy.reason ? ` ${escapeHtml(doc.aiUsePolicy.reason)}` : ''}</p></aside>`
      : '';
    const articleBody = `<main data-pagefind-body>
    <nav aria-label="面包屑"><a href="/">Walker</a> / <a href="/posts">证据</a></nav>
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

    writeHtmlRoute(
      distDir,
      pathname,
      renderHtmlPage(viteTemplate, {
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
        }),
        body: articleBody,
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
        }),
      }),
    );
  }
}

/** 预渲染文章公开演进史列表与各不可变历史版本静态页面（canonical 一律指向当前版）。 */
export function prerenderArticleVersionPages(ctx: PrerenderContext): void {
  const { distDir, viteTemplate, allBySlug, articleVersions } = ctx;
  for (const [versionSlug, versionList] of Object.entries(articleVersions)) {
    if (versionList.length === 0) continue;
    const versionDoc = allBySlug.get(versionSlug);
    const isRemoved = !versionDoc;
    const latestVersion = versionList[versionList.length - 1]!;
    const docTitle = versionDoc?.title || resolveVersionTitle(latestVersion, versionSlug);
    const docSummary = versionDoc?.summary || `${docTitle} 的历史归档版本`;
    const currentPath = `/posts/${encodeURIComponent(versionSlug)}`;
    const historyPath = `${currentPath}/history`;
    const firstAt = versionList[0]!.publishedAt;
    const latestAt = latestVersion.publishedAt;
    const breadcrumbCurrent = isRemoved
      ? escapeHtml(docTitle)
      : `<a href="${escapeHtml(currentPath)}">${escapeHtml(docTitle)}</a>`;
    const archivedNoteHtml = isRemoved
      ? '<p>原文章已下架，本历史版本按公开承诺永久保留。</p>'
      : '';
    const historyBody = `<main>
    <nav aria-label="面包屑"><a href="/">Walker</a> / <a href="/posts">证据</a> / ${breadcrumbCurrent}</nav>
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
          `<li><a href="${escapeHtml(currentPath)}/v/${v.version}"><strong>v${v.version}</strong></a> · <time datetime="${escapeHtml(v.publishedAt)}">${escapeHtml(v.publishedAt.slice(0, 10))}</time><p>${escapeHtml(v.note)}</p></li>`,
      )
      .join('')}</ol>
    <p>${isRemoved ? '<a href="/posts">回到文章目录</a>' : `<a href="${escapeHtml(currentPath)}">回到当前版本</a>`}</p>
  </main>`;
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
        schema: wrapJsonLdGraph(buildCommonJsonLdNodes(historyPath, `版本历史 · ${docTitle}`, docSummary)),
      }),
    );

    for (const v of versionList) {
      const versionPath = `${currentPath}/v/${v.version}`;
      const vTitle = isRemoved ? resolveVersionTitle(v, docTitle) : docTitle;
      const versionHtml = renderArticleMarkdown(ctx, stripFrontmatterBlock(v.body));
      const versionBody = `<main>
      <nav aria-label="面包屑"><a href="/">Walker</a> / <a href="/posts">证据</a> / ${breadcrumbCurrent} / <a href="${escapeHtml(historyPath)}">版本历史</a></nav>
      <article>
        <header>
          <h1>${escapeHtml(vTitle)} <small>v${v.version}</small></h1>
          <p>发布于 <time datetime="${escapeHtml(v.publishedAt)}">${escapeHtml(displayDate(v.publishedAt))}</time></p>
          ${isRemoved ? '<p>原文章已下架，本历史版本按公开承诺永久保留。</p>' : `<p>这是历史版本，内容可能已过时；<a href="${escapeHtml(currentPath)}">当前版本见这里</a>。</p>`}
          <p>变更说明：${escapeHtml(v.note)}</p>
        </header>
        <div class="prose-md">${versionHtml}</div>
        <footer><p>本版本已永久保留（不可修改、不可删除）；如日后下架会在此说明。</p>
        <p><a href="${escapeHtml(historyPath)}">查看全部 ${versionList.length} 个版本</a> · ${isRemoved ? '<a href="/posts">文章目录</a>' : `<a href="${escapeHtml(currentPath)}">当前版本</a>`}</p></footer>
      </article>
    </main>`;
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
          schema: wrapJsonLdGraph(buildCommonJsonLdNodes(versionPath, `${vTitle} v${v.version}`, docSummary)),
        }),
      );
    }
  }
}
