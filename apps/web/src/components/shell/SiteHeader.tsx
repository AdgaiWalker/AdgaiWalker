/**
 * SiteHeader — 页眉：站名 · 关于 / 作品 / 文章 / 在线 · 搜索 · [问] · 配色切换。
 */
import { Moon, Search, Sun, SunMoon } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { SITE_NAME } from '@walker/shared';
import { cycleThemePreference, getThemePreference, type ThemePreference } from '../../lib/theme';
import { prefetchProps } from '../../lib/prefetch-routes';
import { dualEntry } from '../../shared/dual-entry';
import { primaryNavItems } from '../../shared/nav';
import { WEB_ROUTES } from '../../shared/routes';

const THEME_LABELS: Record<ThemePreference, string> = {
  auto: '配色：跟随系统',
  light: '配色：浅色',
  dark: '配色：深色',
};

function isActivePrefix(pathname: string, prefix?: string): boolean {
  if (!prefix) return false;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function SiteHeader({ onOpenSearch }: { onOpenSearch?: (trigger: HTMLElement) => void }) {
  const { pathname } = useLocation();
  const [pref, setPref] = useState<ThemePreference>(() => getThemePreference());
  const ThemeIcon = pref === 'light' ? Sun : pref === 'dark' ? Moon : SunMoon;

  return (
    <header className="site-header">
      <div className="wrap site-header-row">
        <Link to={WEB_ROUTES.home} className="brand">
          {SITE_NAME}
        </Link>
        <nav className="site-nav" aria-label="站点">
          {primaryNavItems.map((item) => (
            <Link
              key={item.href}
              to={item.href}
              className="site-nav-link"
              aria-current={isActivePrefix(pathname, item.matchPrefix) ? 'page' : undefined}
              {...prefetchProps(item.href)}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="site-header-ctl">
          {onOpenSearch ? (
            <button
              type="button"
              className="theme-toggle"
              aria-label="搜索（⌘K）"
              title="搜索（⌘K）"
              onClick={(e) => onOpenSearch(e.currentTarget)}
            >
              <Search size={15} aria-hidden />
            </button>
          ) : null}
          <Link
            to={dualEntry.ask.path}
            className="header-pill"
            aria-current={isActivePrefix(pathname, dualEntry.ask.path) ? 'page' : undefined}
            {...prefetchProps(dualEntry.ask.path)}
          >
            {dualEntry.ask.label}
          </Link>
          <button
            type="button"
            className="theme-toggle"
            aria-label={THEME_LABELS[pref]}
            title={THEME_LABELS[pref]}
            onClick={() => setPref(cycleThemePreference())}
          >
            <ThemeIcon size={16} aria-hidden />
          </button>
        </div>
      </div>
    </header>
  );
}
