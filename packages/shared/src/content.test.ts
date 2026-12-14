import { describe, expect, it } from 'vitest';
import { expandWikiLinks, isBrowsePostType, validatePublishablePost } from './content.js';

describe('expandWikiLinks', () => {
  const known: Record<string, string> = {
    'ferry-theory': '/posts/ferry-theory',
  };

  it('默认保持未成篇词条为纯文本（兼容既有行为）', () => {
    const out = expandWikiLinks(
      '见 [[ferry-theory|Ferry]] 与 [[nl-programming|自然语言编程心法]]。',
      (slug) => known[slug],
    );
    expect(out).toBe('见 [Ferry](/posts/ferry-theory) 与 自然语言编程心法。');
  });

  it('开启 unresolvedHtml 后，未成篇词条渲染为带 title 的 span 并转义 HTML', () => {
    const out = expandWikiLinks(
      '见 [[ferry-theory|Ferry]]、[[future-topic]] 与 [[xss|<img src=x onerror=alert(1)>]]。',
      (slug) => known[slug],
      { unresolvedHtml: true },
    );
    expect(out).toBe(
      '见 [Ferry](/posts/ferry-theory)、<span class="wikilink-unresolved" title="待写词条">future-topic</span> 与 <span class="wikilink-unresolved" title="待写词条">&lt;img src=x onerror=alert(1)&gt;</span>。',
    );
  });

  it('空白 slug 或空别名保持原样不破坏文本', () => {
    expect(expandWikiLinks('[[ ]] [[a| ]]', () => undefined, { unresolvedHtml: true })).toBe('[[ ]] [[a| ]]');
  });

  it('配置 resolveLabel 后，无别名双链优先显示目标文章标题，保留显式别名与未成篇回退', () => {
    const titles: Record<string, string> = {
      'ferry-theory': '渡论构建',
      'fear-as-fuel': '我的畏惧，也是动力',
    };
    const out = expandWikiLinks(
      '见 [[fear-as-fuel]]、[[ferry-theory|Ferry]] 与 [[missing-note]]。',
      (slug) => (titles[slug] ? `/posts/${slug}` : undefined),
      { resolveLabel: (slug) => titles[slug] },
    );
    expect(out).toBe('见 [我的畏惧，也是动力](/posts/fear-as-fuel)、[Ferry](/posts/ferry-theory) 与 missing-note。');
  });
});

describe('isBrowsePostType 与 validatePublishablePost', () => {
  it('仅排除 tool，其余类型（含 wise/learn/project）统一进 /posts', () => {
    expect(isBrowsePostType('knowledge')).toBe(true);
    expect(isBrowsePostType('wise')).toBe(true);
    expect(isBrowsePostType('learn')).toBe(true);
    expect(isBrowsePostType('tool')).toBe(false);
    expect(isBrowsePostType('TOOL')).toBe(false);
  });

  it('校验公开文章必填字段与摘要去重', () => {
    const existing = new Map([['已有摘要', 'other']]);
    const bad = validatePublishablePost({
      slug: 'new-one',
      frontmatter: {
        visibility: 'public',
        form: 'note',
        domain: 'ai',
        intent: 'share',
        valueMode: 'utility',
        aiUsePolicy: { level: 'AI-2' },
        updated: '2026-11-28',
        summary: '已有摘要',
      },
      existingPublicSummaries: existing,
    });
    expect(bad.ok).toBe(false);
    expect(bad.issues.some((msg) => msg.includes('other'))).toBe(true);
  });
});
