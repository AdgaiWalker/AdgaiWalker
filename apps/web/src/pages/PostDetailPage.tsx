/**
 * 文章详情（页）— 纸页阅读：左侧吸顶目录 + 660px 正文 + 文末收口。
 * 章节归属（看见 / 用好 / 造物）与系列位置写在标题上方，随时可退回所在章。
 * 非默认语言无译文时，保留英文壳层并在正文上方给出轻提示、正文标注 lang="zh-CN"。
 */
import { useMemo, useRef } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  articleVersionListPath,
  chapterOf,
  DEFAULT_LOCALE,
  getChapterById,
  isSubstantiallyRevised,
  LOCALE_META,
  localizePath,
} from '@walker/shared';
import {
  getBacklinksForPost,
  getOutgoingRelatedPosts,
  getPostBySlug,
  getPostsBySeries,
  getSeriesNeighborsForSlug,
  useContentRevision,
  type ContentItem,
} from '../content';
import { getAllPostBodies, getPostBodyBySlug } from '../content-bodies';
import { useBodiesRevision } from '../lib/content-events';
import { ArticleEnd } from '../components/article/ArticleEnd';
import { ArticleMediaEnhancer } from '../components/article/ArticleMediaEnhancer';
import { ArticleStrip } from '../components/article/ArticleStrip';
import type { BrowseLocationState } from '../components/paper/EntryList';
import { useCodeCopyButtons } from '../hooks/useCodeCopyButtons';
import { useTocActive } from '../hooks/useTocActive';
import { useI18n } from '../i18n/context';
import { useLocaleTranslations } from '../i18n/translations';
import { useLiveSyncPending } from '../lib/live-content';
import { renderArticleHtml, safeDecodeSlug } from '../lib/render-article-html';
import { buildArticleOutline } from '../shared/article-outline';
import { dualEntry } from '../shared/dual-entry';
import { formatIsoDay } from '../shared/format';
import { CHAPTER_QUERY_KEY, WEB_ROUTES } from '../shared/routes';

function estimateReadingMinutes(body: string, isEnglish: boolean): number {
  if (isEnglish) {
    const words = body.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.ceil(words / 220));
  }
  return Math.max(1, Math.ceil(body.replace(/\s+/g, '').length / 400));
}

export function PostDetailPage() {
  const { slug = '' } = useParams();
  const { t, path } = useI18n();
  useContentRevision();
  const liveSyncPending = useLiveSyncPending();
  const post = getPostBySlug(safeDecodeSlug(slug));

  if (!post) {
    if (liveSyncPending) {
      return <div className="page-loading" aria-busy="true" />;
    }
    return (
      <div className="measure page-head">
        <h1 className="page-title">{t.post.notFoundTitle}</h1>
        <p className="page-dek">
          {t.post.notFoundDescPrefix}
          <Link to={path(dualEntry.browse.path)}>{t.post.backToPosts}</Link>
        </p>
      </div>
    );
  }
  return <PostDetailBody key={post.slug} post={post} />;
}

function PostDetailBody({ post }: { post: ContentItem }) {
  const location = useLocation();
  const { locale, t, path } = useI18n();
  useContentRevision();
  useBodiesRevision();
  const translations = useLocaleTranslations(locale);
  const translation = locale === DEFAULT_LOCALE ? undefined : translations.get(post.slug);
  const isFallbackToPrimary = locale !== DEFAULT_LOCALE && !translation;
  const displayTitle = translation?.title || post.title;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const mobileTocRef = useRef<HTMLDetailsElement>(null);
  const chapter = getChapterById(chapterOf(post), locale);
  const browsePath = path(WEB_ROUTES.browse);
  const chapterHref = `${browsePath}?${CHAPTER_QUERY_KEY}=${chapter.id}`;
  const fromBrowse = (location.state as BrowseLocationState | null)?.fromBrowse;
  const backHref = fromBrowse?.href ?? chapterHref;
  const backLabel = fromBrowse?.label ?? chapter.label;
  const backState = typeof fromBrowse?.scrollY === 'number' ? { restoreScrollY: fromBrowse.scrollY } : undefined;
  const rawBody = translation?.body || getPostBodyBySlug(post.slug) || post.body;
  const readingMinutes = translation
    ? estimateReadingMinutes(rawBody, locale === 'en')
    : (post.readingMinutes ?? estimateReadingMinutes(rawBody, false));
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
  const historyLabel = t.post.historyLabel(post.versionCount ?? 0);
  const historyHref = path(articleVersionListPath(post.slug));
  const statusLabel = post.status ? (t.post.statusLabels[post.status] ?? '') : '';
  const originalZhHref = localizePath(`${WEB_ROUTES.browse}/${encodeURIComponent(post.slug)}`, DEFAULT_LOCALE);

  const { html, toc } = useMemo(
    () => buildArticleOutline(renderArticleHtml(rawBody, { locale })),
    [rawBody, locale],
  );

  const tocIds = useMemo(() => toc.map((item) => item.id), [toc]);
  const activeId = useTocActive(tocIds);
  useCodeCopyButtons(bodyRef, html);

  return (
    <div className="article-page">
      <ArticleStrip
        title={displayTitle}
        slug={post.slug}
        series={post.series}
        backHref={backHref}
        backLabel={backLabel}
        backState={backState}
        titleRef={titleRef}
      />

      <div className="wrap article-grid">
        <aside className="article-rail" aria-label={t.post.railAria}>
          <div className="article-rail-inner">
            {toc.length > 1 ? (
              <nav aria-label={t.post.tocAria}>
                <p className="rail-label">{t.post.tocTitle}</p>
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
              <Link to={path(`${WEB_ROUTES.graph}?focus=${encodeURIComponent(post.slug)}`)} className="rail-link">
                {t.post.postGraphLink}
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
                  <Link to={`${browsePath}?series=${encodeURIComponent(seriesName)}`}>
                    {seriesName} {seriesIndex + 1}/{seriesItems.length}
                  </Link>
                </>
              ) : null}
            </p>
            <h1 ref={titleRef} className="article-title" tabIndex={-1}>
              {displayTitle}
            </h1>
            <dl className="article-meta">
              <div>
                <dt>{t.post.publishedLabel}</dt>
                <dd>
                  <time dateTime={formatIsoDay(post.date)}>{formatIsoDay(post.date)}</time>
                </dd>
              </div>
              <div>
                <dt>{t.post.readingLabel}</dt>
                <dd>
                  {t.post.readingMinutes(readingMinutes)}
                  {statusLabel ? ` · ${statusLabel}` : ''}
                </dd>
              </div>
              <div>
                <dt>{t.post.revisedLabel}</dt>
                <dd>
                  {isSubstantiallyRevised(post) && post.revisedAt ? (
                    <>
                      <time dateTime={formatIsoDay(post.revisedAt)}>
                        {formatIsoDay(post.revisedAt)}
                      </time>
                      {historyLabel ? (
                        <>
                          {' · '}
                          <Link to={historyHref}>{historyLabel}</Link>
                        </>
                      ) : null}
                    </>
                  ) : historyLabel ? (
                    <Link to={historyHref}>{historyLabel}</Link>
                  ) : (
                    t.post.firstEdition
                  )}
                </dd>
              </div>
            </dl>
          </header>

          {isFallbackToPrimary ? (
            <aside className="translation-fallback" aria-label={t.post.fallbackAria}>
              <p>{t.post.fallbackNotice}</p>
              <Link to={originalZhHref} hrefLang={LOCALE_META[DEFAULT_LOCALE].htmlLang}>
                {t.post.fallbackReadOriginal}
              </Link>
            </aside>
          ) : null}

          {toc.length >= 3 ? (
            <details ref={mobileTocRef} className="article-toc-inline">
              <summary className="article-toc-summary">{t.post.tocTitle}</summary>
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

          <div
            ref={bodyRef}
            className="prose"
            lang={isFallbackToPrimary ? LOCALE_META[DEFAULT_LOCALE].htmlLang : undefined}
            dangerouslySetInnerHTML={{ __html: html }}
          />
          <ArticleMediaEnhancer containerRef={bodyRef} html={html} />

          {post.resources?.length ? (
            <section className="article-resources" aria-labelledby="res-label">
              <p id="res-label" className="rail-label">
                {t.post.projectResources}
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
