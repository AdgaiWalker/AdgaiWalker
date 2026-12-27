import { describe, expect, it } from 'vitest';
import {
  comparePostsByActivityDesc,
  isSubstantiallyRevised,
  resolveEffectivePostDay,
  resolveMilestoneRevisedAt,
} from './post-chrono.js';

describe('post-chrono（文章活跃时间轴与里程碑修订）', () => {
  it.each([
    [[], ''],
    [[{ publishedAt: '2026-10-13T10:00:00.000Z' }], ''],
    [[{ publishedAt: '2026-10-13T10:00:00.000Z' }, { publishedAt: '2026-11-01T08:30:00.000Z' }], '2026-11-01T08:30:00.000Z'],
    [[{ publishedAt: '2026-10-13T10:00:00.000Z' }, { publishedAt: '2026-11-01T08:30:00.000Z' }, { publishedAt: '2026-11-20T12:00:00.000Z' }], '2026-11-20T12:00:00.000Z'],
  ])('resolveMilestoneRevisedAt(%j) = %s', (versions, expected) => {
    expect(resolveMilestoneRevisedAt([...versions])).toBe(expected);
  });

  it.each([
    [{ date: '2026-08-20' }, '2026-08-20'],
    [{ date: '2026-08-20T16:00:00.000Z', revisedAt: '2026-11-24T09:15:00.000Z' }, '2026-11-24'],
    [{ date: '2026-11-24', revisedAt: '2026-11-20T09:15:00.000Z' }, '2026-11-24'],
    [{ date: '2026-11-24', revisedAt: 'invalid-date' }, '2026-11-24'],
    [{ date: 'bad', revisedAt: '2026-11-25T00:00:00.000Z' }, '2026-11-25'],
    [{ date: 'bad' }, ''],
  ])('resolveEffectivePostDay(%o) = %s', (input, expected) => {
    expect(resolveEffectivePostDay(input)).toBe(expected);
  });

  it.each([
    [{ date: '2026-08-20' }, false],
    [{ date: '2026-08-20', revisedAt: '2026-08-20T23:59:59.000Z' }, false],
    [{ date: '2026-08-20', revisedAt: '2026-08-19T23:59:59.000Z' }, false],
    [{ date: '2026-08-20', revisedAt: '2026-08-21T00:00:01.000Z' }, true],
    [{ date: 'bad', revisedAt: '2026-08-21' }, false],
  ])('isSubstantiallyRevised(%o) = %s', (input, expected) => {
    expect(isSubstantiallyRevised(input)).toBe(expected);
  });

  it('comparePostsByActivityDesc 按有效日期、同日时间戳、同系列顺序及标题/slug 回退排序', () => {
    const items = [
      { slug: 'new-plain', title: '当日新作', date: '2026-11-24' },
      { slug: 'other-b', title: '更早文章', date: '2026-08-19', series: '其他系列', seriesOrder: 1 },
      { slug: 'series-b', title: '啊排前面但序号在后', date: '2026-08-20', series: '桌面点子', seriesOrder: 2 },
      { slug: 'old-revised', title: '旧文新修', date: '2026-05-01', revisedAt: '2026-11-24T10:00:00.000Z' },
      { slug: 'same-day-later', title: '当日更晚修订', date: '2026-11-24', revisedAt: '2026-11-24T15:30:00.000Z' },
      { slug: 'series-a', title: '系列第二字头', date: '2026-08-20', series: '桌面点子', seriesOrder: 1 },
    ];
    expect(items.sort(comparePostsByActivityDesc).map((p) => p.slug)).toEqual([
      'same-day-later', 'old-revised', 'new-plain', 'series-a', 'series-b', 'other-b',
    ]);

    const tieItems = [
      { slug: 'z-slug', title: '相同标题', date: '2026-09-01', series: 'A', seriesOrder: null },
      { slug: 'a-slug', title: '相同标题', date: '2026-09-01', series: 'A', seriesOrder: 1 },
      { slug: 'plain', title: '啊无系列', date: '2026-09-01' },
      { slug: 'other', title: '啊另一系列', date: '2026-09-01', series: 'B', seriesOrder: 99 },
      { slug: 'b-slug', title: '相同标题', date: '2026-09-01', series: 'A', seriesOrder: null },
    ];
    expect(tieItems.sort(comparePostsByActivityDesc).map((i) => i.slug)).toEqual([
      'a-slug',
      'b-slug',
      'z-slug',
      'other',
      'plain',
    ]);
  });
});
