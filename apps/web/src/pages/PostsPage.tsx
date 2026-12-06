/**
 * 文章目录（/posts）— Wiki 检索 + 三章筛选 + 按年归档；右上角进入脉络。
 * 章节与检索词都放在 URL（?c=see|use|make&q=...），单入口 navigate(replace) 同步，可分享可回退。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CHAPTERS, chapterById, chapterOf, comparePostsByActivityDesc, parseChapterId } from '@walker/shared';
import { publicApi } from '../api/public-api';
import { getBrowseItems, getPostsBySeries } from '../content';
import { EntryList } from '../components/paper/EntryList';
import { dualEntry } from '../shared/dual-entry';
import { groupPostsByYear } from '../shared/posts-timeline';
import { CHAPTER_QUERY_KEY, WEB_ROUTES } from '../shared/routes';

const reportedSearchMisses = new Set<string>();
const SEARCH_MISS_DEBOUNCE_MS = 600;
let cachedBodies: Record<string, string> | null = null;

export function PostsPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const seriesParam = (params.get('series') ?? '').trim();
  const active = parseChapterId(params.get(CHAPTER_QUERY_KEY));
  const query = params.get('q') ?? '';
  const needle = query.trim().toLowerCase();
  const [bodies, setBodies] = useState<Record<string, string> | null>(() => cachedBodies);

  useEffect(() => {
    if (!needle || bodies) return;
    let cancelled = false;
    void import('../content-bodies').then(({ getAllPostBodies }) => {
      const next = getAllPostBodies();
      cachedBodies = next;
      if (!cancelled) setBodies(next);
    });
    return () => {
      cancelled = true;
    };
  }, [needle, bodies]);

  const all = useMemo(
    () => [...getBrowseItems()].sort(comparePostsByActivityDesc),
    [],
  );
  const seriesItems = useMemo(
    () => (seriesParam ? getPostsBySeries(seriesParam) : []),
    [seriesParam],
  );
  const visible = useMemo(() => {
    if (seriesParam) return [];
    const byChapter = active ? all.filter((item) => chapterOf(item) === active) : all;
    if (!needle) return byChapter;
    return byChapter.filter((item) => {
      const body = item.body || bodies?.[item.slug] || '';
      const haystack = `${item.title} ${item.summary} ${item.series ?? ''} ${(item.tags ?? []).join(' ')} ${body}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [all, active, bodies, needle, seriesParam]);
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
              {seriesParam} · {seriesItems.length} 篇
            </h1>
            <Link to={WEB_ROUTES.browse} className="section-aux">
              全部文章
            </Link>
          </div>
        </header>

        {seriesItems.length === 0 ? (
          <p className="empty-note">没有找到这个系列。</p>
        ) : (
          <EntryList
            items={seriesItems}
            fromBrowse={{
              href: `${WEB_ROUTES.browse}?series=${encodeURIComponent(seriesParam)}`,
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
    return search ? `${WEB_ROUTES.browse}?${search}` : WEB_ROUTES.browse;
  };

  const updateQuery = (nextQ: string) => {
    const next = new URLSearchParams();
    if (active) next.set(CHAPTER_QUERY_KEY, active);
    if (nextQ.trim()) next.set('q', nextQ);
    const search = next.toString();
    navigate({ pathname: WEB_ROUTES.browse, search: search ? `?${search}` : '' }, { replace: true });
  };

  return (
    <div className="measure">
      <header className="page-head">
        <h1 className="page-title">{dualEntry.browse.title}</h1>
        {active ? <p className="page-dek">{chapterById(active).dek}</p> : null}
      </header>

      <input
        type="search"
        className="wiki-filter"
        aria-label="检索 Wiki 条目"
        placeholder="搜索…"
        value={query}
        onChange={(event) => updateQuery(event.target.value)}
      />

      <nav className="tabs" aria-label="章节">
        <Link to={buildBrowseHref()} className="tab" aria-current={active ? undefined : 'page'}>
          全部
        </Link>
        {CHAPTERS.map((chapter) => (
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
        <Link to={WEB_ROUTES.graph} className="tab tab-aside">
          脉络
        </Link>
      </nav>

      {byYear.length === 0 ? (
        <p className="empty-note">{needle ? '没有匹配的条目。' : '这一章还没有文章。'}</p>
      ) : (
        byYear.map(({ year, items }) => (
          <section key={year || 'unknown'} className="year-group" aria-label={`${year} 年`}>
            <h2 className="year-label">{year > 0 ? year : '—'}</h2>
            <EntryList
              items={items}
              fromBrowse={{
                href: buildBrowseHref(active ?? undefined, query),
                label: active ? chapterById(active).label : dualEntry.browse.title,
              }}
            />
          </section>
        ))
      )}
    </div>
  );
}
