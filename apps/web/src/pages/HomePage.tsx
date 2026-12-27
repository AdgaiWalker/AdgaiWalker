/**
 * 首页 — 纸页自述 → 作品 → 文章（按年 + 展开其余）→ 在线。
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { comparePostsByActivityDesc } from '@walker/shared/content';
import type { SiteLocale } from '@walker/shared/i18n';
import { getBrowseItems, getReadablePublicSlugs, useContentRevision } from '../content';
import { getHomeWorkSections, getProfile, getStarterPosts, STUDIO_SITE_URL, type WorkEntry } from '../data/profile';
import { BrowseLink, EntryList, postHref } from '../components/paper/EntryList';
import { OnlineSection } from '../components/paper/OnlineSection';
import { useI18n } from '../i18n/context';
import { applyTranslationToEntry, useLocaleTranslations } from '../i18n/translations';
import { groupPostsByYear } from '../shared/posts-timeline';
import { WEB_ROUTES } from '../shared/routes';
import { prefetchProps } from '../lib/prefetch-routes';

const INITIAL_POSTS = 8;

function WorkRows({ entries, locale }: { entries: readonly WorkEntry[]; locale: SiteLocale }) {
  return (
    <ul className="work-list">
      {entries.map((entry) => (
        <li key={entry.id} className="work-item">
          <div className="work-head">
            {entry.slug ? (
              <Link to={postHref(entry.slug, locale)} className="work-title">{entry.name}</Link>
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
  const { locale, t, path } = useI18n();
  const profile = getProfile(locale);
  const starterPosts = getStarterPosts(locale);
  const translations = useLocaleTranslations(locale);
  const contentRev = useContentRevision();
  const [showOlder, setShowOlder] = useState(false);

  const homeBrowseReturn = useMemo(
    () => ({ href: path(WEB_ROUTES.home), label: t.home.homeLabel }),
    [path, t.home.homeLabel],
  );

  const readableSlugs = useMemo(
    () => getReadablePublicSlugs(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contentRev],
  );

  const visibleStarterPosts = useMemo(
    () => starterPosts.filter((post) => readableSlugs.has(post.slug)),
    [starterPosts, readableSlugs],
  );

  const { featured: featuredWork, more: moreWorks } = useMemo(
    () => getHomeWorkSections(locale, { readableSlugs }),
    [locale, readableSlugs],
  );

  const essays = useMemo(
    () =>
      [...getBrowseItems()]
        .filter((item) => item.type !== 'project' && item.type !== 'idea' && item.slug !== 'idea-cocreate')
        .sort(comparePostsByActivityDesc)
        .map((item) => applyTranslationToEntry(item, translations)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [translations, contentRev],
  );

  const visibleEssays = useMemo(() => (showOlder ? essays : essays.slice(0, INITIAL_POSTS)), [essays, showOlder]);
  const byYear = useMemo(() => groupPostsByYear(visibleEssays), [visibleEssays]);
  const hiddenCount = Math.max(0, essays.length - INITIAL_POSTS);
  const meHref = path(WEB_ROUTES.me);
  const browseHref = path(WEB_ROUTES.browse);

  return (
    <div className="measure home">
      <section className="hero">
        <h1 className="hero-title">{profile.greeting}</h1>
        {profile.intro.map((line) => (
          <p key={line} className="hero-dek">{line}</p>
        ))}
        <div className="hero-links">
          <Link to={meHref} className="hero-more" {...prefetchProps(meHref)}>{t.home.moreAboutMe}</Link>
          <a href={STUDIO_SITE_URL} className="hero-more" target="_blank" rel="noopener noreferrer">{t.home.myStudio}</a>
        </div>
      </section>

      <section id="work" className="home-section" aria-labelledby="sec-work">
        <span id="make" aria-hidden="true" />
        <h2 id="sec-work" className="section-title">{t.home.workHeading}</h2>
        <WorkRows entries={featuredWork} locale={locale} />
        {moreWorks.length > 0 ? (
          <details className="gadgets-fold">
            <summary className="gadgets-summary">{t.home.moreWorks(moreWorks.length)}</summary>
            <WorkRows entries={moreWorks} locale={locale} />
          </details>
        ) : null}
      </section>

      <section id="posts" className="home-section" aria-labelledby="sec-posts">
        <div className="section-head">
          <h2 id="sec-posts" className="section-title">{t.home.postsHeading}</h2>
          <Link to={browseHref} className="section-aux" {...prefetchProps(browseHref)}>{t.home.allPosts}</Link>
        </div>

        {visibleStarterPosts.length > 0 ? (
          <div className="year-group">
            <span className="year-label">{t.home.starterLabel}</span>
            <div className="entry-list">
              {visibleStarterPosts.map((post) => {
                const title = translations.get(post.slug)?.title || post.title;
                return (
                  <BrowseLink key={post.slug} to={postHref(post.slug, locale)} fromBrowse={homeBrowseReturn} className="entry">
                    <span className="entry-title">{title}</span>
                  </BrowseLink>
                );
              })}
            </div>
          </div>
        ) : null}

        {byYear.map(({ year, items }) => (
          <div key={year || 'unknown'} className="year-group">
            <span className="year-label">{year > 0 ? year : '—'}</span>
            <EntryList items={items} fromBrowse={homeBrowseReturn} />
          </div>
        ))}

        {!showOlder && hiddenCount > 0 ? (
          <button type="button" className="older-posts-btn" onClick={() => setShowOlder(true)}>
            {t.home.showOlder(hiddenCount)}
          </button>
        ) : null}
      </section>

      <OnlineSection />
    </div>
  );
}
