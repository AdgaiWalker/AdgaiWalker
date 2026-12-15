/**
 * AppShell — 纸页壳：页眉 + 正文 + 页脚，全站同一根 660px 阅读中轴。
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useI18n, useSyncDocumentLang } from '../i18n/context';
import { useSearchHotkey } from '../hooks/useSearchHotkey';
import { applySiteTheme } from '../lib/theme';
import { prefetchProps } from '../lib/prefetch-routes';
import { SITE_LINKS } from '../shared/constants';
import { dualEntry } from '../shared/dual-entry';
import { getFooterNavItems } from '../shared/nav';
import { ErrorBoundary } from './ErrorBoundary';
import type { BrowseLocationState } from './paper/EntryList';
import { SiteHeader } from './shell/SiteHeader';
import { VersionDriftNotice } from './ui/VersionDriftNotice';

const OmniBarModal = lazy(() =>
  import('./ui/OmniBarModal').then((m) => ({ default: m.OmniBarModal })),
);

export function AppShell() {
  const location = useLocation();
  const { pathname, hash } = location;
  const { locale, t, path } = useI18n();
  useSyncDocumentLang(locale);
  const footerNav = getFooterNavItems(locale);
  const askHref = path(dualEntry.ask.path);
  const restoreScrollY = (location.state as BrowseLocationState | null)?.restoreScrollY;
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  const openSearch = useCallback((el?: HTMLElement) => {
    triggerRef.current = el ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSearchMounted(true);
    setSearchOpen(true);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    const prev = triggerRef.current;
    triggerRef.current = null;
    window.setTimeout(() => prev?.focus?.(), 0);
  }, []);

  useSearchHotkey(() => openSearch(), !searchOpen);

  useEffect(() => {
    applySiteTheme();
  }, []);

  useEffect(() => {
    if (hash) {
      const id = decodeURIComponent(hash.slice(1));
      const target = document.getElementById(id);
      if (target) {
        target.scrollIntoView?.();
        return;
      }
      const raf = window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView?.());
      return () => window.cancelAnimationFrame(raf);
    }
    if (typeof restoreScrollY === 'number' && Number.isFinite(restoreScrollY)) {
      window.scrollTo?.(0, restoreScrollY);
      return;
    }
    window.scrollTo?.(0, 0);
  }, [pathname, hash, restoreScrollY]);

  return (
    <div className="site">
      <a className="skip-link" href="#main">{t.nav.skipToMain}</a>
      <SiteHeader onOpenSearch={(el) => openSearch(el)} />
      <main id="main" className="site-main">
        <ErrorBoundary key={pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <footer className="site-footer">
        <div className="wrap site-footer-row">
          <nav className="site-footer-nav" aria-label={t.nav.footerNavLabel}>
            {footerNav.map((item) => (
              <Link key={item.href} to={item.href} {...prefetchProps(item.href)}>{item.label}</Link>
            ))}
            <a href={SITE_LINKS.rss}>RSS</a>
            <a href={SITE_LINKS.llms}>llms.txt</a>
            <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="license noreferrer">
              CC BY-NC-SA 4.0
            </a>
          </nav>
          <Link to={askHref} className="header-pill" {...prefetchProps(askHref)}>{t.nav.askCta}</Link>
        </div>
      </footer>
      <VersionDriftNotice />
      {searchMounted ? (
        <Suspense fallback={null}>
          <OmniBarModal open={searchOpen} onClose={closeSearch} />
        </Suspense>
      ) : null}
    </div>
  );
}
