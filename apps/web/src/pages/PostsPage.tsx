/**
 * 文章目录（/posts）— Wiki 检索 + 三章筛选 + 按年归档；右上角进入脉络。
 * 章节与检索词都放在 URL（?c=see|use|make&q=...），单入口 navigate(replace) 同步，可分享可回退。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  chapterOf,
  comparePostsByActivityDesc,
  getChapterById,
  getChapters,
  parseChapterId,
} from '@walker/shared/content';
import { publicApi } from '../api/public-api';
import { getBrowseItems, getPostsBySeries, useContentRevision } from '../content';
import { useBodiesRevision } from '../lib/content-events';
import { EntryList } from '../components/paper/EntryList';
import { useI18n } from '../i18n/context';
import { applyTranslationToEntry, useLocaleTranslations } from '../i18n/translations';
import { groupPostsByYear } from '../shared/posts-timeline';
import { CHAPTER_QUERY_KEY, WEB_ROUTES } from '../shared/routes';

const reportedSearchMisses = new Set<string>();
const SEARCH_MISS_DEBOUNCE_MS = 600;
let cachedBodies: Record<string, string> | null = null;

export function PostsPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { locale, t, path } = useI18n();
  const translations = useLocaleTranslations(locale);
  const contentRev = useContentRevision();
  const bodiesRev = useBodiesRevision();
  const chapters = getChapters(locale);
  const browsePath = path(WEB_ROUTES.browse);
  const graphPath = path(WEB_ROUTES.graph);
  const seriesParam = (params.get('series') ?? '').trim();
  const active = parseChapterId(params.get(CHAPTER_QUERY_KEY));
  const query = params.get('q') ?? '';
  const needle = query.trim().toLowerCase();
  const [bodies, setBodies] = useState<Record<string, string> | null>(() => cachedBodies);

  useEffect(() => {
    if (!needle && !bodies) return;
    let cancelled = false;
    void import('../content-bodies').then(({ getAllPostBodies }) => {
      const next = getAllPostBodies();
      cachedBodies = next;
      if (!cancelled) setBodies(next);
    });
    return () => {
      cancelled = true;
    };
  }, [needle, bodiesRev]);

  const all = useMemo(
    () =>
      [...getBrowseItems()]
        .sort(comparePostsByActivityDesc)
        .map((item) => applyTranslationToEntry(item, translations)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [translations, contentRev],
  );
  const seriesItems = useMemo(
    () =>
      (seriesParam ? getPostsBySeries(seriesParam) : []).map((item) =>
        applyTranslationToEntry(item, translations),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seriesParam, translations, contentRev],
  );
  const visible = useMemo(() => {
    if (seriesParam) return [];
    const byChapter = active ? all.filter((item) => chapterOf(item) === active) : all;
    if (!needle) return byChapter;
    return byChapter.filter((item) => {
      const tr = translations.get(item.slug);
      const body = tr?.body || item.body || bodies?.[item.slug] || '';
      const haystack = `${item.title} ${item.summary} ${item.series ?? ''} ${(item.tags ?? []).join(' ')} ${body}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [all, active, bodies, needle, seriesParam, translations]);
  const byYear = useMemo(() => groupPostsByYear(visible), [visible]);

  useEffect(() => {
    if (seriesParam) return;
    const term = query.trim();
    if (term.length < 2 || visible.length > 0 || (needle && !bodies)) return;
    const dedupKey = term.toLowerCase();
    if (reportedSearchMisses.has(dedupKey)) return;
    const timer = window.setTimeout(() => {
      reportedSearchMisses.add(dedupKey);
      void publicApi.searchMiss(term).catch(() => {
        /* 统计上报失败静默忽略，不影响浏览 */
      });
    }, SEARCH_MISS_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, needle, bodies, seriesParam, visible.length]);

  if (seriesParam) {
    return (
      <div className="measure">
        <header className="page-head">
          <div className="page-head-row">
            <h1 className="page-title">
              {t.posts.seriesTitle(seriesParam, seriesItems.length)}
            </h1>
            <Link to={browsePath} className="section-aux">
              {t.posts.allArticles}
            </Link>
          </div>
        </header>

        {seriesItems.length === 0 ? (
          <p className="empty-note">{t.posts.seriesNotFound}</p>
        ) : (
          <EntryList
            items={seriesItems}
            fromBrowse={{
              href: `${browsePath}?series=${encodeURIComponent(seriesParam)}`,
              label: seriesParam,
            }}
          />
        )}
      </div>
    );
  }

  const buildBrowseHref = (nextChapter?: string, nextQ = query) => {
    const next = new URLSearchParams();
    if (nextChapter) next.set(CHAPTER_QUERY_KEY, nextChapter);
    if (nextQ.trim()) next.set('q', nextQ);
    const search = next.toString();
    return search ? `${browsePath}?${search}` : browsePath;
  };

  const updateQuery = (nextQ: string) => {
    const next = new URLSearchParams();
    if (active) next.set(CHAPTER_QUERY_KEY, active);
    if (nextQ.trim()) next.set('q', nextQ);
    const search = next.toString();
    navigate({ pathname: browsePath, search: search ? `?${search}` : '' }, { replace: true });
  };

  const activeChapter = active ? getChapterById(active, locale) : null;

  return (
    <div className="measure">
      <header className="page-head">
        <h1 className="page-title">{t.posts.title}</h1>
        {activeChapter ? <p className="page-dek">{activeChapter.dek}</p> : null}
      </header>

      <input
        type="search"
        className="wiki-filter"
        aria-label={t.posts.searchAria}
        placeholder={t.posts.searchPlaceholder}
        value={query}
        onChange={(event) => updateQuery(event.target.value)}
      />

      <nav className="tabs" aria-label={t.posts.chaptersNavLabel}>
        <Link to={buildBrowseHref()} className="tab" aria-current={active ? undefined : 'page'}>
          {t.posts.allTab}
        </Link>
        {chapters.map((chapter) => (
          <Link
            key={chapter.id}
            to={buildBrowseHref(chapter.id)}
            className="tab"
            aria-current={active === chapter.id ? 'page' : undefined}
          >
            <span className="tab-no">{chapter.no}</span>
            {chapter.label}
          </Link>
        ))}
        <Link to={graphPath} className="tab tab-aside">
          {t.posts.graphTab}
        </Link>
      </nav>

      {byYear.length === 0 ? (
        <p className="empty-note">{needle ? t.posts.emptySearch : t.posts.emptyChapter}</p>
      ) : (
        byYear.map(({ year, items }) => (
          <section key={year || 'unknown'} className="year-group" aria-label={t.posts.yearSectionAria(year)}>
            <h2 className="year-label">{year > 0 ? year : '—'}</h2>
            <EntryList
              items={items}
              fromBrowse={{
                href: buildBrowseHref(active ?? undefined, query),
                label: activeChapter ? activeChapter.label : t.posts.title,
              }}
            />
          </section>
        ))
      )}
    </div>
  );
}
