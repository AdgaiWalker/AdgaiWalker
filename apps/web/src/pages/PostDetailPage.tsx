/**
 * 文章详情（页）— 纸页阅读：左侧吸顶目录 + 660px 正文 + 文末收口。
 * 稳态静态阅读直接消费构建期预渲染分片（0 KB 正文包 / 0 KB marked+DOMPurify）；
 * 仅当 R2 实时快照接管或访问未静态打包的新文章时，才按需懒加载正文包与渲染器。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  articleVersionListPath,
  chapterOf,
  getChapterById,
  isSubstantiallyRevised,
} from '@walker/shared/content';
import { DEFAULT_LOCALE, LOCALE_META, localizePath } from '@walker/shared/i18n';
import {
  getBacklinksForPost,
  getOutgoingRelatedPosts,
  getPostBySlug,
  getPostsBySeries,
  getSeriesNeighborsForSlug,
  useContentRevision,
  type BacklinkEntry,
  type ContentItem,
} from '../content';
import { useBodiesRevision } from '../lib/content-events';
import { ArticleEnd } from '../components/article/ArticleEnd';
import { ArticleFollowCta } from '../components/article/ArticleFollowCta';
import { ArticleMediaEnhancer } from '../components/article/ArticleMediaEnhancer';
import { ArticleStrip } from '../components/article/ArticleStrip';
import type { BrowseLocationState } from '../components/paper/EntryList';
import { useCodeCopyButtons } from '../hooks/useCodeCopyButtons';
import { useTocActive } from '../hooks/useTocActive';
import { useI18n } from '../i18n/context';
import { useLocaleTranslations } from '../i18n/translations';
import { isLiveContentOverridden, useLiveSyncPending } from '../lib/live-content';
import { getCachedPostShard, hasStaticPostShard, loadPostShard } from '../post-shards';
import { buildArticleOutline, type TocItem } from '../shared/article-outline';
import { dualEntry } from '../shared/dual-entry';
import { formatIsoDay } from '../shared/format';
import type { PrecomputedPostShard } from '../shared/precomputed-types';
import { CHAPTER_QUERY_KEY, WEB_ROUTES } from '../shared/routes';
import { safeDecodeSlug } from '../shared/slug';

function estimateReadingMinutes(body: string, isEnglish: boolean): number {
  if (isEnglish) {
    const words = body.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.ceil(words / 220));
  }
  return Math.max(1, Math.ceil(body.replace(/\s+/g, '').length / 400));
}

interface LiveRenderedArticle {
  html: string;
  toc: TocItem[];
  backlinks: BacklinkEntry[];
  outgoing: ContentItem[];
  readingMinutes: number;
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
  const contentRev = useContentRevision();
  const bodiesRev = useBodiesRevision();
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

  const neighbors = getSeriesNeighborsForSlug(post.slug);
  const excludeNeighbors = useMemo(
    () => [neighbors.prev?.slug, neighbors.next?.slug],
    [neighbors.prev?.slug, neighbors.next?.slug],
  );

  const liveOverridden = isLiveContentOverridden();
  const staticShardAvailable = hasStaticPostShard(post.slug);
  const needsLiveFallback = liveOverridden || !staticShardAvailable;

  const [shard, setShard] = useState<PrecomputedPostShard | null>(() =>
    needsLiveFallback ? null : getCachedPostShard(post.slug, locale),
  );
  const [shardMissing, setShardMissing] = useState(false);
  const [liveRendered, setLiveRendered] = useState<LiveRenderedArticle | null>(null);

  useEffect(() => {
    if (needsLiveFallback) return;
    const cached = getCachedPostShard(post.slug, locale);
    if (cached && cached.slug === post.slug) {
      setShard(cached);
      setShardMissing(false);
      return;
    }
    let cancelled = false;
    void loadPostShard(post.slug, locale).then((loaded) => {
      if (cancelled) return;
      if (loaded) {
        setShard(loaded);
        setShardMissing(false);
      } else {
        setShardMissing(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [post.slug, locale, needsLiveFallback]);

  const useLivePath = needsLiveFallback || shardMissing;

  useEffect(() => {
    if (!useLivePath) {
      setLiveRendered(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      import('../content-bodies'),
      import('../lib/render-article-html'),
    ]).then(([bodiesMod, renderMod]) => {
      if (cancelled) return;
      const allBodies = bodiesMod.getAllPostBodies();
      const rawBody = translation?.body || bodiesMod.getPostBodyBySlug(post.slug) || post.body;
      const outline = buildArticleOutline(renderMod.renderArticleHtml(rawBody, { locale }));
      const backlinks = getBacklinksForPost(post.slug, excludeNeighbors, allBodies);
      const outgoing = getOutgoingRelatedPosts(post.slug, excludeNeighbors, allBodies);
      const readingMinutes = translation
        ? estimateReadingMinutes(rawBody, locale === 'en')
        : (post.readingMinutes ?? estimateReadingMinutes(rawBody, false));
      setLiveRendered({
        html: outline.html,
        toc: outline.toc,
        backlinks,
        outgoing,
        readingMinutes,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    useLivePath,
    post.slug,
    post.body,
    post.readingMinutes,
    locale,
    translation,
    excludeNeighbors,
    contentRev,
    bodiesRev,
  ]);

  const shardView = useMemo(() => {
    if (!shard) return null;
    const localized = locale !== DEFAULT_LOCALE ? shard.locales?.[locale] : undefined;
    const backlinks: BacklinkEntry[] = [];
    for (const hit of shard.backlinks) {
      const source = getPostBySlug(hit.slug);
      if (source) backlinks.push({ post: source, snippet: hit.snippet });
    }
    const outgoing: ContentItem[] = [];
    for (const targetSlug of shard.outgoingSlugs) {
      const target = getPostBySlug(targetSlug);
      if (target) outgoing.push(target);
    }
    return {
      html: localized?.html ?? shard.html,
      toc: localized?.toc ?? shard.toc,
      backlinks,
      outgoing,
      readingMinutes: translation
        ? estimateReadingMinutes(translation.body, locale === 'en')
        : (post.readingMinutes ?? 1),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shard, locale, translation, post.readingMinutes, contentRev]);

  const activeView = useLivePath ? (liveRendered ?? shardView) : shardView;
  const html = activeView?.html ?? '';
  const toc = useMemo(() => activeView?.toc ?? [], [activeView?.toc]);
  const backlinks = useMemo(() => activeView?.backlinks ?? [], [activeView?.backlinks]);
  const outgoing = useMemo(() => activeView?.outgoing ?? [], [activeView?.outgoing]);
  const readingMinutes = activeView?.readingMinutes ?? (post.readingMinutes ?? 1);

  const seriesName = post.series?.trim() ?? '';
  const seriesItems = seriesName ? getPostsBySeries(seriesName) : [];
  const seriesIndex = seriesItems.findIndex((item) => item.slug === post.slug);
  const historyLabel = t.post.historyLabel(post.versionCount ?? 0);
  const historyHref = path(articleVersionListPath(post.slug));
  const statusLabel = post.status ? (t.post.statusLabels[post.status] ?? '') : '';
  const originalZhHref = localizePath(`${WEB_ROUTES.browse}/${encodeURIComponent(post.slug)}`, DEFAULT_LOCALE);

  const tocIds = useMemo(() => toc.map((item) => item.id), [toc]);
  const { activeId, selectTocId } = useTocActive(tocIds);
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
                      <a
                        href={`#${item.id}`}
                        aria-current={activeId === item.id ? 'location' : undefined}
                        onClick={() => selectTocId(item.id)}
                      >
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
                        selectTocId(item.id);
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

          {activeView ? (
            <>
              <div
                ref={bodyRef}
                className="prose"
                lang={isFallbackToPrimary ? LOCALE_META[DEFAULT_LOCALE].htmlLang : undefined}
                dangerouslySetInnerHTML={{ __html: html }}
              />
              <ArticleMediaEnhancer containerRef={bodyRef} html={html} />

              <ArticleFollowCta
                slug={post.slug}
                domain={post.domain}
                series={post.series}
                tags={post.tags}
                locale={locale}
              />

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
            </>
          ) : (
            <div className="page-loading" aria-busy="true" />
          )}
        </article>
      </div>
    </div>
  );
}
