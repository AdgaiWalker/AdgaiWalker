/**
 * EntryList + BrowseLink — 纸页条目行与带来源滚动记忆的链接。
 */
import type { MouseEvent, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  isSubstantiallyRevised,
  resolveEffectivePostDay,
} from '@walker/shared/content';
import {
  DEFAULT_LOCALE,
  localizePath,
  type SiteLocale,
} from '@walker/shared/i18n';
import { useI18n } from '../../i18n/context';
import { dualEntry } from '../../shared/dual-entry';
import { parseIsoDate } from '../../shared/format';
import { prefetchProps } from '../../lib/prefetch-routes';

export type BrowseReturnTarget = { href: string; label: string };
export type BrowseLocationState = {
  fromBrowse?: BrowseReturnTarget & { scrollY?: number };
  restoreScrollY?: number;
};

export function BrowseLink({
  to,
  className,
  fromBrowse,
  children,
}: {
  to: string;
  className?: string;
  fromBrowse?: BrowseReturnTarget;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!fromBrowse || event.defaultPrevented || event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) {
      return;
    }
    event.preventDefault();
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    navigate(to, { state: { fromBrowse: { ...fromBrowse, scrollY } } });
  };

  return (
    <Link
      to={to}
      className={className}
      onClick={handleClick}
      {...prefetchProps(to)}
    >
      {children}
    </Link>
  );
}

export type Entry = {
  slug: string;
  title: string;
  date: string;
  revisedAt?: string;
  summary?: string;
};

type Props<T extends Entry> = {
  items: readonly T[];
  withSummary?: boolean;
  meta?: (item: T) => string;
  label?: string;
  fromBrowse?: BrowseReturnTarget;
};

export function shortDate(iso: string): string {
  const d = parseIsoDate(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function postHref(slug: string, locale: SiteLocale = DEFAULT_LOCALE): string {
  return localizePath(`${dualEntry.browse.path}/${encodeURIComponent(slug)}`, locale);
}

export function EntryList<T extends Entry>({ items, withSummary = false, meta, label, fromBrowse }: Props<T>) {
  const { locale, t } = useI18n();
  if (items.length === 0) return null;

  return (
    <ul className="entry-list" aria-label={label}>
      {items.map((item) => {
        const effectiveDate = shortDate(resolveEffectivePostDay(item) || item.date);
        const revised = isSubstantiallyRevised(item);
        return (
          <li key={item.slug}>
            <BrowseLink to={postHref(item.slug, locale)} fromBrowse={fromBrowse} className="entry">
              <span className="entry-title">{item.title}</span>
              <span className="entry-meta">
                {meta ? (
                  meta(item)
                ) : (
                  <>
                    {revised ? (
                      <span
                        className="entry-revised"
                        title={t.posts.revisedTooltip(item.date.slice(0, 10), item.revisedAt?.slice(0, 10) ?? '')}
                      >
                        {t.posts.revisedBadge}
                      </span>
                    ) : null}
                    {effectiveDate}
                  </>
                )}
              </span>
              {withSummary && item.summary ? <span className="entry-dek">{item.summary}</span> : null}
            </BrowseLink>
          </li>
        );
      })}
    </ul>
  );
}
