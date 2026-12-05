import { describe, expect, it } from 'vitest';
import { renderArticleHtml } from './render-article-html';

describe('renderArticleHtml', () => {
  it('renders single newline as <br>, double newline as paragraphs, and expands wikilinks', () => {
    const html = renderArticleHtml(
      '---\ntitle: 测试\n---\n\n第一行\n第二行\n\n第三段 [[design-principles|设计原则]]',
      { stripFrontmatter: true },
    );

    expect(html).toContain('第一行<br>第二行');
    expect(html).toContain('<p>第三段 <a href="/posts/design-principles">设计原则</a></p>');
  });
});
