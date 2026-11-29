/**
 * AppShell — 纸页壳：页眉 + 正文 + 页脚，全站同一根 660px 阅读中轴。
 * 兜底：路由级 ErrorBoundary、版本漂移轻提示；原路返回还原滚动，其余切页回顶；按需懒加载 OmniBar。
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useSearchHotkey } from '../hooks/useSearchHotkey';
import { applySiteTheme } from '../lib/theme';
import { isMobileViewport, trackWebEvent } from '../lib/web-telemetry';
import type { BrowseLocationState } from '../shared/browse-return';
import { ErrorBoundary } from './ErrorBoundary';
import { SiteFooter } from './shell/SiteFooter';
import { SiteHeader } from './shell/SiteHeader';
import { VersionDriftNotice } from './ui/VersionDriftNotice';

const OmniBarModal = lazy(() =>
  import('./ui/OmniBarModal').then((m) => ({ default: m.OmniBarModal })),
);

export function AppShell() {
  const location = useLocation();
  const { pathname, hash } = location;
  const restoreScrollY = (location.state as BrowseLocationState | null)?.restoreScrollY;
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  const openSearch = useCallback((trigger?: 'button' | 'hotkey', el?: HTMLElement) => {
    triggerRef.current = el ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSearchMounted(true);
    setSearchOpen(true);
    trackWebEvent('web.omnibar_opened', { trigger: trigger ?? 'hotkey' });
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    const prev = triggerRef.current;
    triggerRef.current = null;
    window.setTimeout(() => prev?.focus?.(), 0);
  }, []);

  useSearchHotkey(() => openSearch('hotkey'), !searchOpen);

  useEffect(() => {
    applySiteTheme();
  }, []);

  useEffect(() => {
    trackWebEvent('web.page_view', {
      path: pathname,
      viewport: isMobileViewport() ? 'mobile' : 'desktop',
    });
  }, [pathname]);

  useEffect(() => {
    if (hash) {
      const id = decodeURIComponent(hash.slice(1));
      const target = document.getElementById(id);
      if (target) {
        target.scrollIntoView?.();
        return;
      }
      const raf = window.requestAnimationFrame(() => {
        document.getElementById(id)?.scrollIntoView?.();
      });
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
      <a className="skip-link" href="#main">
        跳到正文
      </a>
      <SiteHeader onOpenSearch={(el) => openSearch('button', el)} />
      <main id="main" className="site-main">
        <ErrorBoundary key={pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <SiteFooter />
      <VersionDriftNotice />
      {searchMounted ? (
        <Suspense fallback={null}>
          <OmniBarModal open={searchOpen} onClose={closeSearch} />
        </Suspense>
      ) : null}
    </div>
  );
}
