/**
 * 公开站语言上下文 Hook（URL 为唯一真相源，零额外 Provider 样板）。
 */
import { useCallback, useEffect } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import {
  getNextLocale,
  LOCALE_META,
  localizePath,
  resolveLocaleFromPath,
  type SiteLocale,
} from '@walker/shared';
import { getMessages, type WebMessages } from './messages';

const LOCALE_STORAGE_KEY = 'walker:locale';

function useSafeLocation(): { pathname: string; search: string; hash: string } {
  const inRouter = useInRouterContext();
  if (inRouter) {
    // 组件生命周期内不会跨 Router 边界迁移，条件调用安全
    return useLocation();
  }
  if (typeof window !== 'undefined') {
    return {
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    };
  }
  return { pathname: '/', search: '', hash: '' };
}

export function persistLocalePreference(locale: SiteLocale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    /* 隐私模式或无存储环境静默忽略 */
  }
}

export function useLocale(): SiteLocale {
  const { pathname } = useSafeLocation();
  return resolveLocaleFromPath(pathname);
}

export function useSyncDocumentLang(locale: SiteLocale): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = LOCALE_META[locale].htmlLang;
  }, [locale]);
}

export interface I18nHook {
  locale: SiteLocale;
  t: WebMessages;
  path: (rawPath: string) => string;
  nextLocale: SiteLocale;
  switchLocaleHref: string;
}

export function useI18n(): I18nHook {
  const location = useSafeLocation();
  const locale = resolveLocaleFromPath(location.pathname);
  const t = getMessages(locale);
  const nextLocale = getNextLocale(locale);
  const path = useCallback((rawPath: string) => localizePath(rawPath, locale), [locale]);
  const switchLocaleHref = localizePath(
    `${location.pathname}${location.search}${location.hash}`,
    nextLocale,
  );
  return { locale, t, path, nextLocale, switchLocaleHref };
}
