import { describe, expect, it } from 'vitest';
import {
  filterTimelineItems,
  groupPostsByYear,
  listFrequentTags,
  tagFilterKey,
  typeFilterKey,
  type TimelineItem,
} from './posts-timeline';

const sample: TimelineItem[] = [
  {
    slug: 'a',
    title: 'A',
    date: '2026-01-10',
    type: 'knowledge',
    tags: ['AI', '哲学'],
    series: 'Ferry',
  },
  {
    slug: 'b',
    title: 'B',
    date: '2025-06-01',
    type: 'knowledge',
    tags: ['AI'],
  },
  {
    slug: 'c',
    title: 'C',
    date: '2026-03-01',
    type: 'idea',
    tags: ['产品'],
    series: 'Ferry',
  },
];

describe('filterTimelineItems', () => {
  it('all 返回全部', () => {
    expect(filterTimelineItems(sample, 'all')).toHaveLength(3);
  });
  it('other 仅无 series', () => {
    expect(filterTimelineItems(sample, 'other').map((i) => i.slug)).toEqual([
      'b',
    ]);
  });
  it('按系列名精确匹配', () => {
    expect(filterTimelineItems(sample, 'Ferry').map((i) => i.slug)).toEqual([
      'a',
      'c',
    ]);
  });
  it('标签筛选', () => {
    expect(
      filterTimelineItems(sample, tagFilterKey('AI')).map((i) => i.slug),
    ).toEqual(['a', 'b']);
  });
  it('类型筛选', () => {
    expect(
      filterTimelineItems(sample, typeFilterKey('idea')).map((i) => i.slug),
    ).toEqual(['c']);
  });
});

describe('groupPostsByYear', () => {
  it('按年降序分组', () => {
    const g = groupPostsByYear(sample);
    expect(g.map((x) => x.year)).toEqual([2026, 2025]);
    expect(g[0]?.items).toHaveLength(2);
    expect(g[1]?.items.map((i) => i.slug)).toEqual(['b']);
  });

  it('有 revisedAt 跨年修订时按有效活跃年份分组', () => {
    const revised: TimelineItem[] = [
      {
        slug: 'old-revised',
        title: '旧文新修',
        date: '2025-11-19',
        revisedAt: '2026-12-01T02:55:23.791Z',
        type: 'knowledge',
        tags: [],
      },
      {
        slug: 'old-v1',
        title: '未修订旧文',
        date: '2025-05-01',
        type: 'knowledge',
        tags: [],
      },
    ];
    const g = groupPostsByYear(revised);
    expect(g.map((x) => x.year)).toEqual([2026, 2025]);
    expect(g[0]?.items.map((i) => i.slug)).toEqual(['old-revised']);
    expect(g[1]?.items.map((i) => i.slug)).toEqual(['old-v1']);
  });
});

describe('listFrequentTags', () => {
  it('按频次列出标签', () => {
    expect(listFrequentTags(sample, 5)[0]).toBe('AI');
    expect(listFrequentTags(sample, 5).slice(1).sort()).toEqual(
      ['产品', '哲学'].sort(),
    );
  });
});
