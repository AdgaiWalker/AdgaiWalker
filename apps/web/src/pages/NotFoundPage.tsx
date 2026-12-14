/**
 * 404（页）— 诚实说明，给回首页 / 文章 / 问三条路。
 */
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n/context';
import { dualEntry } from '../shared/dual-entry';
import { WEB_ROUTES } from '../shared/routes';

export function NotFoundPage() {
  const { t, path } = useI18n();
  return (
    <div className="measure page-head">
      <h1 className="page-title">{t.notFound.title}</h1>
      <p className="page-dek">{t.notFound.desc}</p>
      <p className="inline-actions">
        <Link to={path(WEB_ROUTES.home)}>{t.notFound.goHome}</Link>
        <Link to={path(dualEntry.browse.path)}>{t.notFound.browseCta}</Link>
        <Link to={path(dualEntry.ask.path)}>{t.notFound.askCta}</Link>
      </p>
    </div>
  );
}
