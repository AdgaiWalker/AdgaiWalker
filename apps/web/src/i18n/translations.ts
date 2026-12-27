/**
 * 按语言懒加载文章译文包（apps/web/src/generated/content-i18n-<locale>.json）。
 * 默认中文（zh-CN）零额外加载成本；次级语言加载一次后常驻内存 Map。
 */
import { useEffect, useState } from 'react';
import {
  DEFAULT_LOCALE,
  type GeneratedTranslationItem,
  type GeneratedTranslationsBundle,
  type SecondaryLocale,
  type SiteLocale,
} from '@walker/shared/i18n';

type TranslationMap = ReadonlyMap<string, GeneratedTranslationItem>;

const EMPTY_MAP: TranslationMap = new Map();
const loadedBundles = new Map<SecondaryLocale, TranslationMap>();
const inflightLoads = new Map<SecondaryLocale, Promise<TranslationMap>>();
const translationListeners = new Set<() => void>();

function emitTranslationChange(): void {
  for (const listener of translationListeners) listener();
}

export function applyLiveTranslations(
  locale: SecondaryLocale,
  items: readonly GeneratedTranslationItem[],
): void {
  const map = new Map<string, GeneratedTranslationItem>();
  for (const item of items) {
    if (item.slug) map.set(item.slug, item);
  }
  loadedBundles.set(locale, map);
  emitTranslationChange();
}

export function hasLoadedTranslations(locale: SecondaryLocale): boolean {
  return loadedBundles.has(locale);
}

async function importLocaleBundle(locale: SecondaryLocale): Promise<GeneratedTranslationsBundle | null> {
  if (locale === 'en') {
    const mod = await import('../generated/content-i18n-en.json');
    return (mod.default ?? mod) as GeneratedTranslationsBundle;
  }
  return null;
}

export function getCachedTranslations(locale: SiteLocale): TranslationMap {
  if (locale === DEFAULT_LOCALE) return EMPTY_MAP;
  return loadedBundles.get(locale) ?? EMPTY_MAP;
}

export function loadTranslations(locale: SiteLocale): Promise<TranslationMap> {
  if (locale === DEFAULT_LOCALE) return Promise.resolve(EMPTY_MAP);
  const existing = loadedBundles.get(locale);
  if (existing) return Promise.resolve(existing);
  const inflight = inflightLoads.get(locale);
  if (inflight) return inflight;
  const promise = importLocaleBundle(locale)
    .then((bundle) => {
      const map = new Map<string, GeneratedTranslationItem>();
      for (const item of bundle?.items ?? []) {
        if (item.slug) map.set(item.slug, item);
      }
      loadedBundles.set(locale, map);
      inflightLoads.delete(locale);
      return map;
    })
    .catch(() => {
      inflightLoads.delete(locale);
      return EMPTY_MAP;
    });
  inflightLoads.set(locale, promise);
  return promise;
}

/** 订阅当前语言译文包：中文立返空 Map，英文按需加载并在就绪或 R2 实时更新后刷新组件。 */
export function useLocaleTranslations(locale: SiteLocale): TranslationMap {
  const [map, setMap] = useState<TranslationMap>(() => getCachedTranslations(locale));

  useEffect(() => {
    if (locale === DEFAULT_LOCALE) {
      setMap(EMPTY_MAP);
      return;
    }
    const onUpdate = () => {
      const next = loadedBundles.get(locale);
      if (next) setMap(next);
    };
    translationListeners.add(onUpdate);
    const cached = loadedBundles.get(locale);
    if (cached) {
      setMap(cached);
    } else {
      let cancelled = false;
      void loadTranslations(locale).then((next) => {
        if (!cancelled) setMap(next);
      });
      return () => {
        cancelled = true;
        translationListeners.delete(onUpdate);
      };
    }
    return () => {
      translationListeners.delete(onUpdate);
    };
  }, [locale]);

  return map;
}

export function applyTranslationToEntry<T extends { slug: string; title: string; summary?: string }>(
  item: T,
  translations: TranslationMap,
): T {
  const tr = translations.get(item.slug);
  if (!tr) return item;
  return {
    ...item,
    title: tr.title || item.title,
    ...(item.summary !== undefined ? { summary: tr.summary || item.summary } : {}),
  };
}
