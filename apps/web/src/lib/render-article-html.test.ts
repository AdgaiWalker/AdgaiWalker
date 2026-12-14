import { describe, expect, it } from 'vitest';
import { renderArticleHtml } from './render-article-html';

describe('renderArticleHtml', () => {
  it('renders single newline as <br>, double newline as paragraphs, and expands wikilinks', () => {
    const md = '---\ntitle: 测试\n---\n\n第一行\n第二行\n\n第三段 [[design-principles|设计原则]] 与 [[design-principles]]';
    const html = renderArticleHtml(md, { stripFrontmatter: true });

    expect(html).toContain('第一行<br>第二行');
    expect(html).toContain('<a href="/posts/design-principles">设计原则</a>');
    expect(html).toContain('<a href="/posts/design-principles">设计原则：用最少的注意力创造更多价值</a>');
    expect(renderArticleHtml(md, { stripFrontmatter: true })).toBe(html);
    expect(renderArticleHtml(md, { stripFrontmatter: false })).not.toBe(html);
  });

  it('bounds LRU cache at 64 entries without breaking output', () => {
    for (let i = 0; i < 80; i += 1) {
      const out = renderArticleHtml(`段落 ${i}`);
      expect(out).toContain(`<p>段落 ${i}</p>`);
    }
    expect(renderArticleHtml('段落 79')).toContain('<p>段落 79</p>');
    expect(renderArticleHtml('段落 0')).toContain('<p>段落 0</p>');
  });
});
