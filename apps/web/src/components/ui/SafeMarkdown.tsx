/**
 * SafeMarkdown — 轻量流式安全 Markdown 渲染器（marked + DOMPurify）。
 */
import { useMemo } from 'react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

export function sanitizeHtml(dirty: string): string {
  return DOMPurify.sanitize(dirty, {
    USE_PROFILES: { html: true },
    ADD_TAGS: ['span'],
    ADD_ATTR: ['class', 'title'],
  });
}

function addSafeExternalTargets(html: string): string {
  return html.replace(
    /<a\s+href="(https?:\/\/[^"]+)"/gi,
    '<a href="$1" target="_blank" rel="noopener noreferrer"',
  );
}

export function SafeMarkdown({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const html = useMemo(() => {
    if (!content) return '';
    const parsed = marked.parse(content, { async: false, breaks: true }) as string;
    return addSafeExternalTargets(sanitizeHtml(parsed));
  }, [content]);

  return (
    <div
      className="prose-md assistant-markdown"
      data-streaming={streaming ? 'true' : undefined}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
