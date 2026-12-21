/**
 * 关于我（/me）— 参考 felixrieseberg.com/about-me/?reading=1：
 * 标题下细横线 → 纯衬线短段自述 → 我在做的事 → 我做过的事（无头像、无底部重复表格）。
 */
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { postHref } from '../components/paper/EntryList';
import { getProfile } from '../data/profile';
import { useI18n } from '../i18n/context';
import { SITE_LINKS } from '../shared/constants';

export function MePage() {
  const { locale, t } = useI18n();
  const profile = getProfile(locale);
  const activeWork = profile.work.filter((item) => item.years?.endsWith('–'));
  const publicProjects = profile.projects.filter((project) => Boolean(project.slug || project.link));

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
          <Link to={postHref('dora-gear', locale)}>{t.me.gearLink}</Link>
          {t.me.practiceMid}
          <Link to={postHref('idea-cocreate', locale)}>{t.me.ideaLink}</Link>
          {t.me.practiceSuffix}
        </p>

        <h2>{t.me.whatIDoHeading}</h2>
        <p>
          {t.me.whatIDoPrefix}
          <Link to={postHref(profile.aboutLink.slug, locale)}>{t.me.physicalBotLink}</Link>
          {t.me.whatIDoMid}
          {activeWork.map((item, index) => (
            <Fragment key={item.name}>
              {index > 0 ? (index === activeWork.length - 1 ? t.me.andJoin : t.me.listJoin) : null}
              {item.link ? (
                <a href={item.link} target="_blank" rel="noopener noreferrer">
                  {item.name}
                </a>
              ) : (
                item.name
              )}
            </Fragment>
          ))}
          {t.me.whatIDoSuffix}
        </p>
        <p>
          {t.me.projectsPrefix}
          {publicProjects.map((project, index) => (
            <Fragment key={project.name}>
              {index > 0 ? t.me.listJoin : null}
              {project.slug ? (
                <Link to={postHref(project.slug, locale)}>{project.name}</Link>
              ) : project.link ? (
                <a href={project.link} target="_blank" rel="noopener noreferrer">
                  {project.name}
                </a>
              ) : (
                project.name
              )}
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
