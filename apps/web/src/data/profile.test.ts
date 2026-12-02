import { describe, expect, it } from 'vitest';
import { getBrowseItems } from '../content';
import { PROFILE } from './profile';

describe('profile SSOT', () => {
  it('aboutLink、work 与 projects 引用的每个 slug 都在公开文章库里（无死链）', () => {
    const slugs = new Set(getBrowseItems().map((item) => item.slug));
    expect(slugs.has(PROFILE.aboutLink.slug)).toBe(true);
    for (const entry of [...PROFILE.work, ...PROFILE.projects]) {
      if (entry.slug) expect(slugs.has(entry.slug)).toBe(true);
    }
  });
});
