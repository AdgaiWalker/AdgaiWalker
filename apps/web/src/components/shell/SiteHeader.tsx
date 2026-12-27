/**
 * SiteHeader — 页眉：站名 · 关于 / 作品 / 文章 / 在线 · 搜索 · [问] · 语言切换 · 配色切换。
 */
import { Moon, Search, Sun, SunMoon } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LOCALE_META, SITE_NAME } from '@walker/shared/i18n';
import { persistLocalePreference, useI18n } from '../../i18n/context';
import { cycleThemePreference, getThemePreference, type ThemePreference } from '../../lib/theme';
import { prefetchProps } from '../../lib/prefetch-routes';
import { dualEntry } from '../../shared/dual-entry';
import { getPrimaryNavItems } from '../../shared/nav';
import { WEB_ROUTES } from '../../shared/routes';

function isActivePrefix(pathname: string, prefix?: string): boolean {
  if (!prefix) return false;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function SiteHeader({ onOpenSearch }: { onOpenSearch?: (trigger: HTMLElement) => void }) {
  const { pathname } = useLocation();
  const { locale, t, path, nextLocale, switchLocaleHref } = useI18n();
  const [pref, setPref] = useState<ThemePreference>(() => getThemePreference());
  const ThemeIcon = pref === 'light' ? Sun : pref === 'dark' ? Moon : SunMoon;
  const navItems = getPrimaryNavItems(locale);
  const askHref = path(dualEntry.ask.path);
  const targetMeta = LOCALE_META[nextLocale];

  return (
    <header className="site-header">
      <div className="wrap site-header-row">
        <Link to={path(WEB_ROUTES.home)} className="brand">
          {SITE_NAME}
        </Link>
        <nav className="site-nav" aria-label={t.nav.siteNavLabel}>
          {navItems.map((item) => (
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
              aria-label={t.nav.searchLabel}
              title={t.nav.searchLabel}
              onClick={(e) => onOpenSearch(e.currentTarget)}
            >
              <Search size={15} aria-hidden />
            </button>
          ) : null}
          <Link
            to={askHref}
            className="header-pill"
            aria-current={isActivePrefix(pathname, askHref) ? 'page' : undefined}
            {...prefetchProps(askHref)}
          >
            {t.nav.ask}
          </Link>
          <Link
            to={switchLocaleHref}
            className="lang-toggle"
            hrefLang={targetMeta.htmlLang}
            lang={targetMeta.htmlLang}
            aria-label={t.nav.switchLocaleAria(targetMeta.nativeLabel)}
            onClick={() => persistLocalePreference(nextLocale)}
          >
            {targetMeta.shortLabel}
          </Link>
          <button
            type="button"
            className="theme-toggle"
            aria-label={t.nav.themeLabels[pref]}
            title={t.nav.themeLabels[pref]}
            onClick={() => setPref(cycleThemePreference())}
          >
            <ThemeIcon size={16} aria-hidden />
          </button>
        </div>
      </div>
    </header>
  );
}
