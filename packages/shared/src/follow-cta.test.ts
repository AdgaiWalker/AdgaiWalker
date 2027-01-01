import { describe, expect, it } from 'vitest';
import { FOLLOW_WECHAT_ID, FOLLOW_X_URL, resolveFollowCta } from './follow-cta.js';

describe('resolveFollowCta 涨粉与私域出口映射', () => {
  it('中文方法类文章默认给 X、微信号复制与 RSS 三个真实出口', () => {
    const cta = resolveFollowCta({ slug: 'codex-intro', domain: 'ai', locale: 'zh-CN' });
    expect(cta.variant).toBe('practice');
    expect(cta.channels.map((c) => c.id)).toEqual(['x', 'wechat', 'rss']);
    expect(cta.channels[0].href).toBe(FOLLOW_X_URL);
    expect(cta.channels[1].displayValue).toContain(FOLLOW_WECHAT_ID);
    expect(cta.channels[2].href).toBe('/rss.xml');
  });

  it('生活/日记类切到 notebook 语气，英文页只给 X 与 RSS', () => {
    expect(resolveFollowCta({ slug: 'x', domain: 'life', tags: ['日记'], locale: 'zh-CN' }).variant).toBe('notebook');
    const en = resolveFollowCta({ slug: 'x', domain: 'life', locale: 'en' });
    expect(en.variant).toBe('en');
    expect(en.channels.map((c) => c.id)).toEqual(['x', 'rss']);
  });
});
