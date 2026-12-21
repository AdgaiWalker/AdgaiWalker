import { describe, expect, it } from 'vitest';
import { getBrowseItems } from '../content';
import { getHomeWorkSections, PROFILE } from './profile';

describe('profile SSOT', () => {
  it('aboutLink、work 与 projects 引用的每个 slug 都在公开文章库里（无死链）', () => {
    const slugs = new Set(getBrowseItems().map((item) => item.slug));
    expect(slugs.has(PROFILE.aboutLink.slug)).toBe(true);
    for (const entry of [...PROFILE.work, ...PROFILE.projects]) {
      if (entry.slug) expect(slugs.has(entry.slug)).toBe(true);
    }
  });

  it('首页作品区中英文共用同一顺位：默认 4 项核心作品 + 折叠 7 项，私有仓 dsh-mail 不挂外链', () => {
    const zh = getHomeWorkSections('zh-CN');
    const en = getHomeWorkSections('en');
    expect(zh.featured.map((item) => item.name)).toEqual([
      'Goodloop',
      'DoraZoom',
      'OwnLine',
      'Minimal UX',
    ]);
    expect(en.featured.map((item) => item.name)).toEqual([
      'Goodloop',
      'DoraZoom',
      'OwnLine',
      'Minimal UX',
    ]);
    expect(zh.more).toHaveLength(7);
    expect(en.more).toHaveLength(7);
    const dshMailZh = zh.more.find((item) => item.name === 'dsh-mail');
    const dshMailEn = en.more.find((item) => item.name === 'dsh-mail');
    expect(dshMailZh).toBeDefined();
    expect(dshMailZh?.link).toBeUndefined();
    expect(dshMailEn?.link).toBeUndefined();
  });
});
