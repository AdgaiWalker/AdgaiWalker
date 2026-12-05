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

export function renderArticleHtml(
  markdown: string,
  options: { stripFrontmatter?: boolean } = {},
): string {
  const body = options.stripFrontmatter ? stripFrontmatterBlock(markdown) : markdown;
  const expanded = expandWikiLinks(
    body,
    (target) => {
      const hit = getPostBySlug(target);
      return hit ? articleCurrentPath(hit.slug) : undefined;
    },
    { unresolvedHtml: true },
  );
  return sanitizeHtml(marked.parse(expanded, { async: false, gfm: true, breaks: true }) as string);
}
