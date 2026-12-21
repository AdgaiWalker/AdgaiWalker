/**
 * OnlineSection — 在线（首页 #online 与 /me 共用），数据源为 profile.ts。
 * 支持普通链接行（href）与点击复制行（copyValue，如微信号）。
 */
import { getProfile } from '../../data/profile';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { useI18n } from '../../i18n/context';

export function OnlineSection({ id = 'online', headingId = 'sec-online' }: { id?: string; headingId?: string }) {
  const { locale, t } = useI18n();
  const profile = getProfile(locale);
  const { isCopied, copy } = useCopyFeedback(1800);

  return (
    <section id={id} className="home-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="section-title">
        {t.online.heading}
      </h2>
      <ul className="online-list">
        {profile.online.map((row) => (
          <li key={row.platform}>
            {row.copyValue ? (
              <button
                type="button"
                className="online-row online-copy-btn"
                onClick={() => void copy(row.copyValue!, row.platform)}
              >
                <span className="online-name">{row.platform}</span>
                <span className="entry-meta">
                  {isCopied(row.platform) ? t.online.copied(row.copyValue!) : row.handle}
                </span>
              </button>
            ) : (
              <a
                className="online-row"
                href={row.href}
                {...(row.href?.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              >
                <span className="online-name">{row.platform}</span>
                <span className="entry-meta">{row.handle}</span>
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
