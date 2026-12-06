/**
 * 文章 Markdown → 安全 HTML 统一管道（WikiLink 展开 + frontmatter 剥离 + DOMPurify）。
 */
import { marked } from 'marked';
import {
  articleCurrentPath,
  expandWikiLinks,
  stripFrontmatterBlock,
} from '@walker/shared';
import { getPostBySlug } from '../content';
import { sanitizeHtml } from '../components/ui/SafeMarkdown';

export function safeDecodeSlug(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const HTML_CACHE_MAX_ENTRIES = 64;
const htmlCache = new Map<string, string>();

export function renderArticleHtml(
  markdown: string,
  options: { stripFrontmatter?: boolean } = {},
): string {
  const key = `${options.stripFrontmatter ? '1' : '0'}:${markdown}`;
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
      return hit ? articleCurrentPath(hit.slug) : undefined;
    },
    { unresolvedHtml: true },
  );
  const html = sanitizeHtml(marked.parse(expanded, { async: false, gfm: true, breaks: true }) as string);

  if (htmlCache.size >= HTML_CACHE_MAX_ENTRIES) {
    const oldestKey = htmlCache.keys().next().value;
    if (oldestKey !== undefined) htmlCache.delete(oldestKey);
  }
  htmlCache.set(key, html);
  return html;
}
