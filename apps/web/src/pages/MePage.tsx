/**
 * 关于我（/me）— 参考 felixrieseberg.com/about-me/?reading=1：
 * 标题下细横线 → 纯衬线短段自述 → 我在做的事 → 我做过的事（无头像、无底部重复表格）。
 */
import { Fragment, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { postHref } from '../components/paper/EntryList';
import { getReadablePublicSlugs, useContentRevision } from '../content';
import { getHomeWorkSections, getProfile, resolveWorkEntry, type WorkEntry } from '../data/profile';
import { useI18n } from '../i18n/context';
import { SITE_LINKS } from '../shared/constants';

function WorkInlineLink({ entry, locale }: { entry: WorkEntry; locale: 'zh-CN' | 'en' }) {
  if (entry.slug) {
    return <Link to={postHref(entry.slug, locale)}>{entry.name}</Link>;
  }
  if (entry.link) {
    return (
      <a href={entry.link} target="_blank" rel="noopener noreferrer">
        {entry.name}
      </a>
    );
  }
  return <>{entry.name}</>;
}

export function MePage() {
  const { locale, t } = useI18n();
  const profile = getProfile(locale);
  const contentRev = useContentRevision();
  const { readableSlugs, studio, coreWorks, sideWorks } = useMemo(() => {
    const slugs = getReadablePublicSlugs();
    const rawStudio = profile.work.find((item) => item.id === 'cuspnow');
    const { featured, more } = getHomeWorkSections(locale, { readableSlugs: slugs });
    return {
      readableSlugs: slugs,
      studio: rawStudio ? resolveWorkEntry(rawStudio, { readableSlugs: slugs }) : undefined,
      coreWorks: featured,
      sideWorks: more.filter(
        (entry) => !entry.isPrivate && Boolean(entry.slug || entry.link) && entry.id !== 'xyzidea',
      ),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, profile, contentRev]);

  return (
    <div className="measure me-page">
      <header className="page-head">
        <h1 className="page-title">{t.me.title}</h1>
      </header>

      <div className="prose">
        {profile.aboutLead.map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          {t.me.practicePrefix}
          {readableSlugs.has('dora-gear') ? (
            <Link to={postHref('dora-gear', locale)}>{t.me.gearLink}</Link>
          ) : (
            t.me.gearLink
          )}
          {t.me.practiceMid}
          {readableSlugs.has('idea-cocreate') ? (
            <Link to={postHref('idea-cocreate', locale)}>{t.me.ideaLink}</Link>
          ) : (
            t.me.ideaLink
          )}
          {t.me.practiceSuffix}
        </p>

        <h2>{t.me.whatIDoHeading}</h2>
        <p>
          {t.me.whatIDoPrefix}
          {readableSlugs.has(profile.aboutLink.slug) ? (
            <Link to={postHref(profile.aboutLink.slug, locale)}>{t.me.physicalBotLink}</Link>
          ) : (
            t.me.physicalBotLink
          )}
          {t.me.whatIDoStudioLead}
          {studio ? <WorkInlineLink entry={studio} locale={locale} /> : null}
          {t.me.whatIDoCoreLead}
          {coreWorks.map((item, index) => (
            <Fragment key={item.id}>
              {index > 0 ? (index === coreWorks.length - 1 ? t.me.andJoin : t.me.listJoin) : null}
              <WorkInlineLink entry={item} locale={locale} />
            </Fragment>
          ))}
          {t.me.whatIDoSuffix}
        </p>
        <p>
          {t.me.projectsPrefix}
          {sideWorks.map((project, index) => (
            <Fragment key={project.id}>
              {index > 0 ? t.me.listJoin : null}
              <WorkInlineLink entry={project} locale={locale} />
            </Fragment>
          ))}
          {t.me.projectsSuffix}
          <a href={SITE_LINKS.github} target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          {t.me.projectsTail}
        </p>

        <h2>{t.me.whatIDidHeading}</h2>
        {profile.did.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        {profile.thanks ? <p>{profile.thanks}</p> : null}
      </div>
    </div>
  );
}
