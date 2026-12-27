/**
 * 文章 Markdown → 安全 HTML 统一管道（WikiLink 展开 + frontmatter 剥离 + DOMPurify）。
 */
import { marked } from 'marked';
import {
  articleCurrentPath,
  expandWikiLinks,
  stripFrontmatterBlock,
} from '@walker/shared/content';
import { DEFAULT_LOCALE, localizePath, type SiteLocale } from '@walker/shared/i18n';
import { enhanceArticleMediaHtml } from '@walker/shared/media';
import { getPostBySlug } from '../content';
import { sanitizeHtml } from '../components/ui/SafeMarkdown';
import { demoteBodyHeadings } from '../shared/article-outline';
import { safeDecodeSlug } from '../shared/slug';

export { safeDecodeSlug };

const HTML_CACHE_MAX_ENTRIES = 64;
const htmlCache = new Map<string, string>();

export function renderArticleHtml(
  markdown: string,
  options: { stripFrontmatter?: boolean; locale?: SiteLocale } = {},
): string {
  const locale = options.locale ?? DEFAULT_LOCALE;
  const key = `${locale}:${options.stripFrontmatter ? '1' : '0'}:${markdown}`;
  const cached = htmlCache.get(key);
  if (cached !== undefined) {
    htmlCache.delete(key);
    htmlCache.set(key, cached);
    return cached;
  }

  const body = options.stripFrontmatter ? stripFrontmatterBlock(markdown) : markdown;
  const expanded = expandWikiLinks(
    body,
    (target) => {
      const hit = getPostBySlug(target);
      return hit ? localizePath(articleCurrentPath(hit.slug), locale) : undefined;
    },
    {
      unresolvedHtml: true,
      resolveLabel: (target) => getPostBySlug(target)?.title,
    },
  );
  const sanitized = demoteBodyHeadings(
    sanitizeHtml(marked.parse(expanded, { async: false, gfm: true, breaks: true }) as string),
  );
  const html = enhanceArticleMediaHtml(sanitized, { locale });

  if (htmlCache.size >= HTML_CACHE_MAX_ENTRIES) {
    const oldestKey = htmlCache.keys().next().value;
    if (oldestKey !== undefined) htmlCache.delete(oldestKey);
  }
  htmlCache.set(key, html);
  return html;
}
