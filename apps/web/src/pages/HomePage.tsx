/**
 * 首页 — 纸页自述 → 作品 → 文章（按年 + 展开其余）→ 在线。
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { comparePostsByActivityDesc } from '@walker/shared';
import { getBrowseItems } from '../content';
import { PROFILE, STARTER_POSTS, type WorkEntry } from '../data/profile';
import { BrowseLink, EntryList, postHref } from '../components/paper/EntryList';
import { OnlineSection } from '../components/paper/OnlineSection';
import { groupPostsByYear } from '../shared/posts-timeline';
import { WEB_ROUTES } from '../shared/routes';
import { prefetchProps } from '../lib/prefetch-routes';

const INITIAL_POSTS = 8;
const HOME_BROWSE_RETURN = { href: WEB_ROUTES.home, label: '首页' } as const;
const FEATURED_WORK_ORDER = ['今日新词', 'xyzidea.com', '未然界域', 'DeepSeek Bot 新手指南'] as const;

function WorkRows({ entries }: { entries: readonly WorkEntry[] }) {
  return (
    <ul className="work-list">
      {entries.map((entry) => (
        <li key={entry.name} className="work-item">
          <div className="work-head">
            {entry.slug ? (
              <Link to={postHref(entry.slug)} className="work-title">{entry.name}</Link>
            ) : entry.link ? (
              <a href={entry.link} className="work-title" target="_blank" rel="noopener noreferrer">
                {entry.name}
              </a>
            ) : (
              <span className="work-title">{entry.name}</span>
            )}
            {entry.years ? <span className="entry-meta">{entry.years}</span> : null}
          </div>
          <p className="work-desc">{entry.story}</p>
        </li>
      ))}
    </ul>
  );
}

export function HomePage() {
  const [showOlder, setShowOlder] = useState(false);

  const featuredWork = useMemo<WorkEntry[]>(() => [
    ...PROFILE.projects.filter((p) => !p.devOnly),
    ...FEATURED_WORK_ORDER
      .map((name) => PROFILE.work.find((w) => w.name === name))
      .filter((w): w is WorkEntry => Boolean(w)),
  ], []);

  const devGadgets = useMemo(() => PROFILE.projects.filter((p) => p.devOnly), []);

  const essays = useMemo(
    () => [...getBrowseItems()].filter((item) => item.type !== 'project' && item.type !== 'idea').sort(comparePostsByActivityDesc),
    [],
  );

  const visibleEssays = useMemo(() => (showOlder ? essays : essays.slice(0, INITIAL_POSTS)), [essays, showOlder]);
  const byYear = useMemo(() => groupPostsByYear(visibleEssays), [visibleEssays]);
  const hiddenCount = Math.max(0, essays.length - INITIAL_POSTS);

  return (
    <div className="measure home">
      <section className="hero">
        <h1 className="hero-title">{PROFILE.greeting}</h1>
        {PROFILE.intro.map((line) => (
          <p key={line} className="hero-dek">{line}</p>
        ))}
        <Link to={WEB_ROUTES.me} className="hero-more" {...prefetchProps(WEB_ROUTES.me)}>更多关于我</Link>
      </section>

      <section id="work" className="home-section" aria-labelledby="sec-work">
        <h2 id="sec-work" className="section-title">作品</h2>
        <WorkRows entries={featuredWork} />
        {devGadgets.length > 0 ? (
          <details className="gadgets-fold">
            <summary className="gadgets-summary">开源小工具（{devGadgets.length}）</summary>
            <WorkRows entries={devGadgets} />
          </details>
        ) : null}
      </section>

      <section id="posts" className="home-section" aria-labelledby="sec-posts">
        <div className="section-head">
          <h2 id="sec-posts" className="section-title">文章</h2>
          <Link to={WEB_ROUTES.browse} className="section-aux" {...prefetchProps(WEB_ROUTES.browse)}>全部</Link>
        </div>

        <div className="year-group">
          <span className="year-label">先读</span>
          <div className="entry-list">
            {STARTER_POSTS.map((post) => (
              <BrowseLink key={post.slug} to={postHref(post.slug)} fromBrowse={HOME_BROWSE_RETURN} className="entry">
                <span className="entry-title">{post.title}</span>
              </BrowseLink>
            ))}
          </div>
        </div>

        {byYear.map(({ year, items }) => (
          <div key={year || 'unknown'} className="year-group">
            <span className="year-label">{year > 0 ? year : '—'}</span>
            <EntryList items={items} fromBrowse={HOME_BROWSE_RETURN} />
          </div>
        ))}

        {!showOlder && hiddenCount > 0 ? (
          <button type="button" className="older-posts-btn" onClick={() => setShowOlder(true)}>
            展开其余 {hiddenCount} 篇
          </button>
        ) : null}
      </section>

      <OnlineSection />
    </div>
  );
}
