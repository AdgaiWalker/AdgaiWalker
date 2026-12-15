import { describe, expect, it } from 'vitest';
import { buildArticleOutline, demoteBodyHeadings } from '../shared/article-outline';
import { renderArticleHtml } from './render-article-html';

describe('renderArticleHtml & demoteBodyHeadings', () => {
  it('正文包含 # 一级标题时自动降级为 h2 并生成左侧目录', () => {
    const md = '# 1、底座\n\n内容一\n\n# 2、内核\n\n## 子项\n\n内容二';
    const html = renderArticleHtml(md);
    expect(html).not.toMatch(/<h1[\s>]/i);
    expect(html).toMatch(/<h2>1、底座<\/h2>/);
    expect(html).toMatch(/<h2>2、内核<\/h2>/);
    expect(html).toMatch(/<h3>子项<\/h3>/);

    const outline = buildArticleOutline(html);
    expect(outline.toc.map((t) => [t.level, t.text])).toEqual([
      [2, '1、底座'],
      [2, '2、内核'],
      [3, '子项'],
    ]);
  });

  it('正文不含 h1 时保持原有标题层级不变', () => {
    const raw = '<h2>Section</h2><p>Body</p><h3>Sub</h3>';
    expect(demoteBodyHeadings(raw)).toBe(raw);
  });
});
