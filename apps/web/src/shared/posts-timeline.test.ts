import { describe, expect, it } from 'vitest';
import { groupPostsByYear, type TimelineItem } from './posts-timeline';

describe('groupPostsByYear', () => {
  it('按年降序分组并按 revisedAt 活跃年份归组', () => {
    const sample: TimelineItem[] = [
      { slug: 'old-revised', title: '旧文新修', date: '2025-11-19', revisedAt: '2026-12-01T02:55:23.791Z', type: 'knowledge', tags: [] },
      { slug: 'old-v1', title: '未修订旧文', date: '2025-05-01', type: 'knowledge', tags: [] },
    ];
    const g = groupPostsByYear(sample);
    expect(g.map((x) => x.year)).toEqual([2026, 2025]);
    expect(g[0]?.items.map((i) => i.slug)).toEqual(['old-revised']);
    expect(g[1]?.items.map((i) => i.slug)).toEqual(['old-v1']);
  });
});
