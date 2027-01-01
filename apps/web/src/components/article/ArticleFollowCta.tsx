import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FOLLOW_WECHAT_ID,
  resolveFollowCta,
  type SiteLocale,
} from '@walker/shared/i18n';
import { trackJourneyAct } from '../../shared/journey-probe';

interface ArticleFollowCtaProps {
  slug: string;
  domain?: string;
  series?: string;
  tags?: readonly string[];
  locale: SiteLocale;
}

export function ArticleFollowCta({ slug, domain, series, tags, locale }: ArticleFollowCtaProps) {
  const cta = useMemo(
    () => resolveFollowCta({ slug, domain, series, tags, locale }),
    [slug, domain, series, tags, locale],
  );
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const copyWechat = async () => {
    trackJourneyAct('copy', { surface: 'article', slug, target: 'wechat', label: 'follow-wechat' });
    try {
      await navigator.clipboard.writeText(FOLLOW_WECHAT_ID);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <aside className="article-follow" aria-label={locale === 'zh-CN' ? '关注与订阅' : 'Follow and subscribe'} data-cta-variant={cta.variant}>
      <p className="article-follow-headline">{cta.headline}</p>
      <p className="article-follow-body">{cta.body}</p>
      <div className="article-follow-actions">
        {cta.channels.map((channel) => {
          if (channel.kind === 'copy') {
            return (
              <span key={channel.id} className="article-follow-wechat">
                {channel.displayValue}{' '}
                <button type="button" className="article-follow-copy" onClick={copyWechat}>
                  {copied ? (locale === 'zh-CN' ? '已复制' : 'Copied') : channel.label}
                </button>
              </span>
            );
          }
          const external = channel.kind === 'external';
          return (
            <a
              key={channel.id}
              className="article-follow-link"
              href={channel.href}
              target={external ? '_blank' : undefined}
              rel={external ? 'noopener noreferrer' : undefined}
              onClick={() => {
                if (channel.id === 'rss') {
                  trackJourneyAct('internal_link', { surface: 'article', slug, target: '/rss.xml', label: 'follow-rss' });
                } else {
                  trackJourneyAct('outbound_link', { surface: 'article', slug, target: channel.href, label: 'follow-x' });
                }
              }}
            >
              {channel.label}
            </a>
          );
        })}
      </div>
    </aside>
  );
}
