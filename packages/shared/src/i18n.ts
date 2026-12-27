/**
 * 多语言契约与路径纯函数（SSOT，零 IO / 零 UI 依赖）。
 *
 * 设计原则：
 * 1. 默认语言（zh-CN）保持无前缀根路径，保护既有外链与书签；
 * 2. 非默认语言使用单段前缀（如 /en/...），通过注册表扩展新语言；
 * 3. 译文文件存储在 content/log/<locale>/<slug>.md，可见性与 aiUsePolicy 严格继承主文档。
 */

export const DEFAULT_LOCALE = 'zh-CN' as const;
export const SUPPORTED_LOCALES = ['zh-CN', 'en'] as const;
export type SiteLocale = (typeof SUPPORTED_LOCALES)[number];
export type SecondaryLocale = Exclude<SiteLocale, typeof DEFAULT_LOCALE>;
export const SECONDARY_LOCALES: readonly SecondaryLocale[] = ['en'] as const;

export interface LocaleMeta {
  code: SiteLocale;
  /** URL 路径前缀：默认语言为空串，其余语言为 `/<dir>` */
  prefix: '' | `/${SecondaryLocale}`;
  /** HTML <html lang="..."> / Schema.org inLanguage / hreflang */
  htmlLang: string;
  /** Open Graph og:locale */
  ogLocale: string;
  /** 本语言自称（用于切换器与语义标注） */
  nativeLabel: string;
  /** 页眉紧凑切换标签 */
  shortLabel: string;
  /** content/log 下的子目录名；默认语言位于 content/log 根目录故为 null */
  dirName: SecondaryLocale | null;
}

export const LOCALE_META: Readonly<Record<SiteLocale, LocaleMeta>> = {
  'zh-CN': {
    code: 'zh-CN',
    prefix: '',
    htmlLang: 'zh-CN',
    ogLocale: 'zh_CN',
    nativeLabel: '中文',
    shortLabel: '中文',
    dirName: null,
  },
  en: {
    code: 'en',
    prefix: '/en',
    htmlLang: 'en',
    ogLocale: 'en_US',
    nativeLabel: 'English',
    shortLabel: 'EN',
    dirName: 'en',
  },
};

export function isSiteLocale(value: unknown): value is SiteLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function isSecondaryLocale(value: unknown): value is SecondaryLocale {
  return typeof value === 'string' && (SECONDARY_LOCALES as readonly string[]).includes(value);
}

export function normalizeLocale(value: string | null | undefined): SiteLocale {
  if (!value) return DEFAULT_LOCALE;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return DEFAULT_LOCALE;
  if (trimmed === 'en' || trimmed.startsWith('en-')) return 'en';
  if (trimmed === 'zh' || trimmed.startsWith('zh-')) return 'zh-CN';
  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === trimmed) return locale;
  }
  return DEFAULT_LOCALE;
}

function splitPathParts(rawPath: string): { pathname: string; suffix: string } {
  const queryIdx = rawPath.indexOf('?');
  const hashIdx = rawPath.indexOf('#');
  let cut = -1;
  if (queryIdx >= 0 && hashIdx >= 0) cut = Math.min(queryIdx, hashIdx);
  else if (queryIdx >= 0) cut = queryIdx;
  else if (hashIdx >= 0) cut = hashIdx;

  const pathname = cut >= 0 ? rawPath.slice(0, cut) : rawPath;
  const suffix = cut >= 0 ? rawPath.slice(cut) : '';
  const normalizedPathname = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return { pathname: normalizedPathname, suffix };
}

/** 从 URL pathname 识别当前语言（仅匹配完整首段前缀，避免误伤 /english 之类路径）。 */
export function resolveLocaleFromPath(rawPath: string): SiteLocale {
  const { pathname } = splitPathParts(rawPath);
  for (const locale of SECONDARY_LOCALES) {
    const prefix = LOCALE_META[locale].prefix;
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return locale;
    }
  }
  return DEFAULT_LOCALE;
}

/** 剥离语言前缀，还原为无前缀的规范基础路径（幂等，如 `/en/en/posts/a` -> `/posts/a`，`/en` -> `/`）。 */
export function stripLocalePrefix(rawPath: string): string {
  const { suffix } = splitPathParts(rawPath);
  let pathname = splitPathParts(rawPath).pathname;
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const locale of SECONDARY_LOCALES) {
      const prefix = LOCALE_META[locale].prefix;
      if (pathname === prefix || pathname === `${prefix}/`) {
        pathname = '/';
        stripped = true;
        break;
      }
      if (pathname.startsWith(`${prefix}/`)) {
        pathname = pathname.slice(prefix.length);
        stripped = true;
        break;
      }
    }
  }
  return `${pathname}${suffix}`;
}

/** 将任意站内路径（可带 query / hash / 旧前缀）转换为目标语言路径。 */
export function localizePath(rawPath: string, locale: SiteLocale): string {
  const base = stripLocalePrefix(rawPath);
  const { pathname, suffix } = splitPathParts(base);
  const prefix = LOCALE_META[locale].prefix;
  if (!prefix) return `${pathname}${suffix}`;
  if (pathname === '/') return `${prefix}${suffix}`;
  return `${prefix}${pathname}${suffix}`;
}

/** 获取双语切换目标语言（多语言扩展时按注册表循环下一项）。 */
export function getNextLocale(current: SiteLocale): SiteLocale {
  const index = SUPPORTED_LOCALES.indexOf(current);
  return SUPPORTED_LOCALES[(index + 1) % SUPPORTED_LOCALES.length] ?? DEFAULT_LOCALE;
}

export type ContentTranslationStatus = 'missing' | 'synced' | 'stale';

export interface GeneratedTranslationItem {
  slug: string;
  locale: SecondaryLocale;
  title: string;
  summary: string;
  body: string;
  updated: string;
  sourceHash: string;
}

export interface GeneratedTranslationsBundle {
  locale: SecondaryLocale;
  generatedAt: string;
  items: GeneratedTranslationItem[];
}

export interface AdminTranslationSummary {
  locale: SecondaryLocale;
  exists: boolean;
  status: ContentTranslationStatus;
  title: string;
  summary: string;
  sourceHash: string;
  updatedAt: string;
}

export interface AdminTranslationDetail extends AdminTranslationSummary {
  slug: string;
  raw: string;
  hash: string | null;
  body: string;
  sourceCurrentHash: string;
  sourceTitle: string;
  sourceSummary: string;
}

export interface TranslationPublishResult {
  ok: boolean;
  slug: string;
  locale: SecondaryLocale;
  commit?: string;
  noop?: boolean;
  error?: string;
}

export function deriveTranslationStatus(
  exists: boolean,
  translationSourceHash: string,
  currentSourceHash: string,
): ContentTranslationStatus {
  if (!exists) return 'missing';
  const a = translationSourceHash.trim();
  const b = currentSourceHash.trim();
  if (a && b && a === b) return 'synced';
  return 'stale';
}

export function extractTranslationMeta(
  frontmatter: Record<string, unknown>,
  fallbackTitle: string,
): { title: string; summary: string; sourceHash: string; updated: string } {
  const asStr = (v: unknown) =>
    v instanceof Date ? v.toISOString() : typeof v === 'string' ? v.trim() : '';
  return {
    title: asStr(frontmatter.title) || fallbackTitle,
    summary: asStr(frontmatter.summary) || asStr(frontmatter.description),
    sourceHash: asStr(frontmatter.sourceHash),
    updated: asStr(frontmatter.updated),
  };
}

function yamlQuote(value: string): string {
  return JSON.stringify(value.replace(/\r\n?/g, '\n').trim());
}

/** 构造新建译文的轻量 frontmatter 模板（不复制 visibility / aiUsePolicy 等主文权威字段）。 */
export function buildTranslationTemplate(input: {
  title: string;
  summary?: string;
  sourceHash: string;
  updated?: string;
  body?: string;
}): string {
  const today = (input.updated?.trim() || new Date().toISOString().slice(0, 10));
  const lines = [
    '---',
    `title: ${yamlQuote(input.title)}`,
    `summary: ${yamlQuote(input.summary ?? '')}`,
    `sourceHash: ${yamlQuote(input.sourceHash)}`,
    `updated: ${yamlQuote(today)}`,
    '---',
    '',
    (input.body ?? '').replace(/\r\n?/g, '\n').trimStart(),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}

/** 校验并更新译文原文本中的 `sourceHash` 与 `updated` 字段（不触碰正文）。 */
export function stampTranslationSourceHash(
  raw: string,
  sourceHash: string,
  updated = new Date().toISOString().slice(0, 10),
): string {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---(\n[\s\S]*)?$/);
  if (!match) {
    return buildTranslationTemplate({
      title: '',
      summary: '',
      sourceHash,
      updated,
      body: normalized,
    });
  }
  const fmLines = match[1]!.split('\n');
  let replacedHash = false;
  let replacedUpdated = false;
  const nextLines = fmLines.map((line) => {
    if (/^\s*sourceHash\s*:/.test(line)) {
      replacedHash = true;
      return `sourceHash: ${yamlQuote(sourceHash)}`;
    }
    if (/^\s*updated\s*:/.test(line)) {
      replacedUpdated = true;
      return `updated: ${yamlQuote(updated)}`;
    }
    return line;
  });
  if (!replacedHash) nextLines.push(`sourceHash: ${yamlQuote(sourceHash)}`);
  if (!replacedUpdated) nextLines.push(`updated: ${yamlQuote(updated)}`);
  const rest = match[2] ?? '\n';
  return `---\n${nextLines.join('\n')}\n---${rest}`;
}
