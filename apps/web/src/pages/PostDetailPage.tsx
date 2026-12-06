/**
 * 文章详情（页）— 纸页阅读：左侧吸顶目录 + 660px 正文 + 文末收口。
 * 章节归属（看见 / 用好 / 造物）与系列位置写在标题上方，随时可退回所在章。
 */
import { useMemo, useRef } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  articleHistoryLabel,
  articleVersionListPath,
  chapterById,
  chapterOf,
  isSubstantiallyRevised,
} from '@walker/shared';
import {
  getBacklinksForPost,
  getOutgoingRelatedPosts,
  getPostBySlug,
  getPostsBySeries,
  getSeriesNeighborsForSlug,
  type ContentItem,
} from '../content';
import { getAllPostBodies, getPostBodyBySlug } from '../content-bodies';
import { ArticleEnd } from '../components/article/ArticleEnd';
import { ArticleStrip } from '../components/article/ArticleStrip';
import type { BrowseLocationState } from '../components/paper/EntryList';
import { useCodeCopyButtons } from '../hooks/useCodeCopyButtons';
import { useTocActive } from '../hooks/useTocActive';
import { renderArticleHtml, safeDecodeSlug } from '../lib/render-article-html';
import { buildArticleOutline } from '../shared/article-outline';
import { STATUS_LABELS } from '../shared/constants';
import { dualEntry } from '../shared/dual-entry';
import { formatIsoDay } from '../shared/format';
import { CHAPTER_QUERY_KEY, WEB_ROUTES } from '../shared/routes';

function estimateReadingMinutes(body: string): number {
  return Math.max(1, Math.ceil(body.replace(/\s+/g, '').length / 400));
}

export function PostDetailPage() {
  const { slug = '' } = useParams();
  const post = getPostBySlug(safeDecodeSlug(slug));

  if (!post) {
    return (
      <div className="measure page-head">
        <h1 className="page-title">没有这篇</h1>
        <p className="page-dek">
          链接可能已改名。<Link to={dualEntry.browse.path}>回到文章目录</Link>
        </p>
      </div>
    );
  }
  return <PostDetailBody key={post.slug} post={post} />;
}

function PostDetailBody({ post }: { post: ContentItem }) {
  const location = useLocation();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const mobileTocRef = useRef<HTMLDetailsElement>(null);
  const chapter = chapterById(chapterOf(post));
  const chapterHref = `${WEB_ROUTES.browse}?${CHAPTER_QUERY_KEY}=${chapter.id}`;
  const fromBrowse = (location.state as BrowseLocationState | null)?.fromBrowse;
  const backHref = fromBrowse?.href ?? chapterHref;
  const backLabel = fromBrowse?.label ?? chapter.label;
  const backState = typeof fromBrowse?.scrollY === 'number' ? { restoreScrollY: fromBrowse.scrollY } : undefined;
  const body = getPostBodyBySlug(post.slug) || post.body;
  const readingMinutes = post.readingMinutes ?? estimateReadingMinutes(body);
  const neighbors = getSeriesNeighborsForSlug(post.slug);
  const excludeNeighbors = [neighbors.prev?.slug, neighbors.next?.slug];
  const allBodies = getAllPostBodies();
  const backlinks = useMemo(
    () => getBacklinksForPost(post.slug, excludeNeighbors, allBodies),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [post.slug, neighbors.prev?.slug, neighbors.next?.slug, allBodies],
  );
  const outgoing = useMemo(
    () => getOutgoingRelatedPosts(post.slug, excludeNeighbors, allBodies),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [post.slug, neighbors.prev?.slug, neighbors.next?.slug, allBodies],
  );
  const seriesName = post.series?.trim() ?? '';
  const seriesItems = seriesName ? getPostsBySeries(seriesName) : [];
  const seriesIndex = seriesItems.findIndex((item) => item.slug === post.slug);
  const historyLabel = articleHistoryLabel(post.versionCount ?? 0);
  const statusLabel = post.status ? (STATUS_LABELS[post.status] ?? '') : '';

  const { html, toc } = useMemo(
    () => buildArticleOutline(renderArticleHtml(body)),
    [body],
  );

  const tocIds = useMemo(() => toc.map((t) => t.id), [toc]);
  const activeId = useTocActive(tocIds);
  useCodeCopyButtons(bodyRef, html);

  return (
    <div className="article-page">
      <ArticleStrip
        title={post.title}
        slug={post.slug}
        series={post.series}
        backHref={backHref}
        backLabel={backLabel}
        backState={backState}
        titleRef={titleRef}
      />

      <div className="wrap article-grid">
        <aside className="article-rail" aria-label="目录与脉络">
          <div className="article-rail-inner">
            {toc.length > 1 ? (
              <nav aria-label="目录">
                <p className="rail-label">目录</p>
                <ol className="toc">
                  {toc.map((item) => (
                    <li key={item.id} className={item.level === 3 ? 'is-sub' : undefined}>
                      <a href={`#${item.id}`} aria-current={activeId === item.id ? 'location' : undefined}>
                        {item.text}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
            ) : null}
            <p className="rail-label">
              <Link to={`${WEB_ROUTES.graph}?focus=${encodeURIComponent(post.slug)}`} className="rail-link">
                本文脉络 →
              </Link>
            </p>
          </div>
        </aside>

        <article className="article">
          <header className="article-head">
            <p className="kicker">
              <Link to={chapterHref}>
                {chapter.no} {chapter.label}
              </Link>
              {seriesName && seriesItems.length >= 2 && seriesIndex >= 0 ? (
                <>
                  {' · '}
                  <Link to={`${WEB_ROUTES.browse}?series=${encodeURIComponent(seriesName)}`}>
                    {seriesName} {seriesIndex + 1}/{seriesItems.length}
                  </Link>
                </>
              ) : null}
            </p>
            <h1 ref={titleRef} className="article-title" tabIndex={-1}>
              {post.title}
            </h1>
            <dl className="article-meta">
              <div>
                <dt>发布</dt>
                <dd>
                  <time dateTime={formatIsoDay(post.date)}>{formatIsoDay(post.date)}</time>
                </dd>
              </div>
              <div>
                <dt>阅读</dt>
                <dd>
                  约 {readingMinutes} 分钟{statusLabel ? ` · ${statusLabel}` : ''}
                </dd>
              </div>
              <div>
                <dt>修订</dt>
                <dd>
                  {isSubstantiallyRevised(post) && post.revisedAt ? (
                    <>
                      <time dateTime={formatIsoDay(post.revisedAt)}>
                        {formatIsoDay(post.revisedAt)}
                      </time>
                      {historyLabel ? (
                        <>
                          {' · '}
                          <Link to={articleVersionListPath(post.slug)}>{historyLabel}</Link>
                        </>
                      ) : null}
                    </>
                  ) : historyLabel ? (
                    <Link to={articleVersionListPath(post.slug)}>{historyLabel}</Link>
                  ) : (
                    '首版'
                  )}
                </dd>
              </div>
            </dl>
          </header>

          {toc.length >= 3 ? (
            <details ref={mobileTocRef} className="article-toc-inline">
              <summary className="article-toc-summary">目录</summary>
              <ol className="toc article-toc-inline-list">
                {toc.map((item) => (
                  <li key={item.id} className={item.level === 3 ? 'is-sub' : undefined}>
                    <a
                      href={`#${item.id}`}
                      aria-current={activeId === item.id ? 'location' : undefined}
                      onClick={() => {
                        if (mobileTocRef.current) mobileTocRef.current.open = false;
                      }}
                    >
                      {item.text}
                    </a>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}

          <div ref={bodyRef} className="prose" dangerouslySetInnerHTML={{ __html: html }} />

          {post.resources?.length ? (
            <section className="article-resources" aria-labelledby="res-label">
              <p id="res-label" className="rail-label">
                项目入口
              </p>
              <ul className="entry-list">
                {post.resources.map((resource) => (
                  <li key={`${resource.type}:${resource.url}`}>
                    <a className="entry" href={resource.url} target="_blank" rel="noreferrer">
                      <span className="entry-title">{resource.name}</span>
                      <span className="entry-meta">↗</span>
                      {resource.description ? <span className="entry-dek">{resource.description}</span> : null}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <ArticleEnd post={post} neighbors={neighbors} backlinks={backlinks} outgoing={outgoing} />
        </article>
      </div>
    </div>
  );
}
