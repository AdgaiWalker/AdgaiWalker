/**
 * EntryList — 纸页条目行：标题 · 右侧等宽元信息 ·（可选）一行简述。
 * 全站列表（首页三章、文章目录、相连、上下篇）共用这一种形态。
 */
import { Link, useNavigate } from 'react-router-dom';
import { handleTransitionLinkClick } from '../../lib/view-transition';
import type { BrowseLocationState, BrowseReturnTarget } from '../../shared/browse-return';
import { dualEntry } from '../../shared/dual-entry';
import { parseIsoDate } from '../../shared/format';

export type Entry = {
  slug: string;
  title: string;
  date: string;
  summary?: string;
};

type Props<T extends Entry> = {
  items: readonly T[];
  /** 是否显示一行简述 */
  withSummary?: boolean;
  /** 右侧元信息；默认 MM.DD */
  meta?: (item: T) => string;
  label?: string;
  /** 来源上下文（点击返回条时原路退回并还原滚动位置） */
  fromBrowse?: BrowseReturnTarget;
};

export function shortDate(iso: string): string {
  const d = parseIsoDate(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function postHref(slug: string): string {
  return `${dualEntry.browse.path}/${encodeURIComponent(slug)}`;
}

export function EntryList<T extends Entry>({ items, withSummary = false, meta, label, fromBrowse }: Props<T>) {
  const navigate = useNavigate();
  if (items.length === 0) return null;
  const makeState = (): BrowseLocationState | undefined =>
    fromBrowse
      ? { fromBrowse: { ...fromBrowse, scrollY: typeof window !== 'undefined' ? window.scrollY : 0 } }
      : undefined;

  return (
    <ul className="entry-list" aria-label={label}>
      {items.map((item) => {
        const href = postHref(item.slug);
        return (
          <li key={item.slug}>
            <Link
              to={href}
              state={makeState()}
              className="entry"
              onClick={(e) => {
                const titleEl = e.currentTarget.querySelector<HTMLElement>('.entry-title');
                handleTransitionLinkClick(e, navigate, href, { state: makeState(), sourceElement: titleEl });
              }}
            >
              <span className="entry-title">{item.title}</span>
              <span className="entry-meta">{meta ? meta(item) : shortDate(item.date)}</span>
              {withSummary && item.summary ? <span className="entry-dek">{item.summary}</span> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
