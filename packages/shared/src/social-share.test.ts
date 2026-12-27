import { describe, expect, it } from 'vitest';
import {
  buildSocialCopyText,
  buildXShareIntentUrl,
  extractSummaryFromRaw,
  getPublicPostUrl,
} from './social-share';

describe('social-share 单一真相源工具', () => {
  it('正确拼接公开文章网址，并处理特殊字符', () => {
    expect(getPublicPostUrl('hello-world')).toBe('https://www.iwalk.pro/posts/hello-world');
    expect(getPublicPostUrl('入门 教程')).toBe('https://www.iwalk.pro/posts/%E5%85%A5%E9%97%A8%20%E6%95%99%E7%A8%8B');
    expect(getPublicPostUrl('vibe0s', 'https://custom.domain/')).toBe('https://custom.domain/posts/vibe0s');
  });

  it('构建标准合法的 X Web Intent URL，清洗摘要、安全截断并保留标签', () => {
    const intentUrl = buildXShareIntentUrl({
      title: '从零搭建 AI 运营样板',
      slug: 'ai-ops-sample',
      summary: '面向真实业务场景：**消除孤岛**，沉淀自动化规则。',
      tags: ['AI', 'IndieHacker'],
    });

    expect(intentUrl.startsWith('https://x.com/intent/tweet?')).toBe(true);
    const parsed = new URL(intentUrl);
    expect(parsed.searchParams.get('url')).toBe('https://www.iwalk.pro/posts/ai-ops-sample');
    const text = parsed.searchParams.get('text') ?? '';
    expect(text).toContain('【从零搭建 AI 运营样板】');
    expect(text).toContain('消除孤岛');
    expect(text).not.toContain('**');
    expect(text).toContain('#AI #IndieHacker');

    const longSummary = '这是一段非常非常长的文字摘要'.repeat(20);
    const longIntent = new URL(buildXShareIntentUrl({
      title: '短标题',
      slug: 'test-slug',
      summary: longSummary,
    }));
    const longText = longIntent.searchParams.get('text') ?? '';
    expect(longText.length).toBeLessThan(160);
    expect(longText).toContain('…');
    expect(longText).toContain('#Walker #AI');
  });

  it('生成全渠道一键复制文案，格式完整清晰', () => {
    const copyText = buildSocialCopyText({
      title: '测试文章',
      slug: 'test-post',
      summary: '测试摘要内容',
      tags: ['NextGen'],
    });

    expect(copyText).toContain('【测试文章】');
    expect(copyText).toContain('测试摘要内容');
    expect(copyText).toContain('🔗 阅读全文：https://www.iwalk.pro/posts/test-post');
    expect(copyText).toContain('#NextGen');
  });

  it('从 raw Markdown 中可靠提取 summary', () => {
    const rawWithFm = `---
title: 测试标题
summary: 这是 frontmatter 中的摘要
date: 2026-10-31
---

# 正文
正文内容第一行。
`;
    expect(extractSummaryFromRaw(rawWithFm)).toBe('这是 frontmatter 中的摘要');

    const rawWithDescription = `---
title: 测试标题
description: "这是 description 中的摘要"
---

正文
`;
    expect(extractSummaryFromRaw(rawWithDescription)).toBe('这是 description 中的摘要');

    const rawNoFm = `# 标题

这是正文首个非标题段落。

第二段。
`;
    expect(extractSummaryFromRaw(rawNoFm)).toBe('这是正文首个非标题段落。');

    expect(extractSummaryFromRaw('')).toBe('');
    expect(extractSummaryFromRaw(null)).toBe('');
  });

  it('支持根据不同角度（金句引用/实战技巧/概览）生成分享文案', () => {
    const payload = {
      title: '设计深模块',
      slug: 'deep-module',
      summary: '最好的模块是深模块：接口简单，实现强大。',
      tags: ['架构', 'APoSD'],
    };

    const quoteUrl = new URL(buildXShareIntentUrl({ ...payload, angle: 'quote' }));
    const quoteText = quoteUrl.searchParams.get('text') ?? '';
    expect(quoteText).toContain('“最好的模块是深模块：接口简单，实现强大。”');
    expect(quoteText).toContain('—— 摘自《设计深模块》');
    expect(quoteText).toContain('#架构 #APoSD');

    const practicalText = buildSocialCopyText({ ...payload, angle: 'practical' });
    expect(practicalText).toContain('💡 实战技巧与要点速查：');
    expect(practicalText).toContain('【设计深模块】');
    expect(practicalText).toContain('最好的模块是深模块');
  });
});
