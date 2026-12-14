import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_META,
  SECONDARY_LOCALES,
  SUPPORTED_LOCALES,
  buildTranslationTemplate,
  deriveTranslationStatus,
  extractTranslationMeta,
  getNextLocale,
  isSecondaryLocale,
  isSiteLocale,
  localizePath,
  normalizeLocale,
  resolveLocaleFromPath,
  stampTranslationSourceHash,
  stripLocalePrefix,
} from './i18n.js';

describe('i18n 契约与路径纯函数', () => {
  it('注册表与语言校验覆盖默认语言和次级语言', () => {
    expect(DEFAULT_LOCALE).toBe('zh-CN');
    expect(SUPPORTED_LOCALES).toEqual(['zh-CN', 'en']);
    expect(SECONDARY_LOCALES).toEqual(['en']);
    expect(LOCALE_META['zh-CN'].prefix).toBe('');
    expect(LOCALE_META.en.prefix).toBe('/en');
    expect(isSiteLocale('zh-CN')).toBe(true);
    expect(isSiteLocale('en')).toBe(true);
    expect(isSiteLocale('fr')).toBe(false);
    expect(isSecondaryLocale('en')).toBe(true);
    expect(isSecondaryLocale('zh-CN')).toBe(false);
    expect(isSecondaryLocale('../en')).toBe(false);
  });

  it('normalizeLocale 与 getNextLocale 行为稳定', () => {
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('EN')).toBe('en');
    expect(normalizeLocale('zh')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLocale('unknown')).toBe('zh-CN');
    expect(normalizeLocale(undefined)).toBe('zh-CN');
    expect(getNextLocale('zh-CN')).toBe('en');
    expect(getNextLocale('en')).toBe('zh-CN');
  });

  it('路径识别、剥离与本地化严格遵守段边界并保留 query/hash', () => {
    expect(resolveLocaleFromPath('/')).toBe('zh-CN');
    expect(resolveLocaleFromPath('/posts/dorazoom')).toBe('zh-CN');
    expect(resolveLocaleFromPath('/english')).toBe('zh-CN');
    expect(resolveLocaleFromPath('/en')).toBe('en');
    expect(resolveLocaleFromPath('/en/')).toBe('en');
    expect(resolveLocaleFromPath('/en/posts/dorazoom')).toBe('en');
    expect(resolveLocaleFromPath('/en/posts?c=see#top')).toBe('en');

    expect(stripLocalePrefix('/en')).toBe('/');
    expect(stripLocalePrefix('/en/')).toBe('/');
    expect(stripLocalePrefix('/en/posts/a?x=1#sec')).toBe('/posts/a?x=1#sec');
    expect(stripLocalePrefix('/english/foo')).toBe('/english/foo');
    expect(stripLocalePrefix('/#work')).toBe('/#work');

    expect(localizePath('/', 'zh-CN')).toBe('/');
    expect(localizePath('/', 'en')).toBe('/en');
    expect(localizePath('/#work', 'en')).toBe('/en#work');
    expect(localizePath('/posts/dorazoom', 'en')).toBe('/en/posts/dorazoom');
    expect(localizePath('/en/posts/dorazoom?c=see', 'zh-CN')).toBe('/posts/dorazoom?c=see');
    expect(localizePath('/en/posts/dorazoom', 'en')).toBe('/en/posts/dorazoom');
  });

  it('译文状态推导与模板/sourceHash 回写准确', () => {
    expect(deriveTranslationStatus(false, '', 'abc')).toBe('missing');
    expect(deriveTranslationStatus(true, 'abc', 'abc')).toBe('synced');
    expect(deriveTranslationStatus(true, 'old', 'abc')).toBe('stale');
    expect(deriveTranslationStatus(true, '', 'abc')).toBe('stale');

    const tpl = buildTranslationTemplate({
      title: 'Hello "Walker"',
      summary: 'A short summary',
      sourceHash: 'hash123',
      updated: '2026-12-13',
      body: 'Body text.',
    });
    expect(tpl).toContain('title: "Hello \\"Walker\\""');
    expect(tpl).toContain('sourceHash: "hash123"');
    expect(tpl).toContain('Body text.');

    const restamped = stampTranslationSourceHash(tpl, 'hash456', '2026-12-14');
    expect(restamped).toContain('sourceHash: "hash456"');
    expect(restamped).toContain('updated: "2026-12-14"');
    expect(restamped).toContain('Body text.');

    const meta = extractTranslationMeta(
      { title: '  Title  ', summary: 'Sum', sourceHash: 'h1', updated: '2026-12-13' },
      'fallback',
    );
    expect(meta).toEqual({ title: 'Title', summary: 'Sum', sourceHash: 'h1', updated: '2026-12-13' });
  });
});
