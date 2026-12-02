import { describe, expect, it } from 'vitest';
import {
  comparePostsByActivityDesc,
  isSubstantiallyRevised,
  resolveEffectivePostDay,
  resolveMilestoneRevisedAt,
} from './post-chrono.js';

describe('post-chrono（文章活跃时间轴与里程碑修订）', () => {
  it('resolveMilestoneRevisedAt 仅对 v2+ 返回最新 publishedAt', () => {
    expect(resolveMilestoneRevisedAt([])).toBe('');
    expect(resolveMilestoneRevisedAt([{ publishedAt: '2026-10-13T10:00:00.000Z' }])).toBe('');
    expect(
      resolveMilestoneRevisedAt([
        { publishedAt: '2026-10-13T10:00:00.000Z' },
        { publishedAt: '2026-11-01T08:30:00.000Z' },
      ]),
    ).toBe('2026-11-01T08:30:00.000Z');
    expect(
      resolveMilestoneRevisedAt([
        { publishedAt: '2026-10-13T10:00:00.000Z' },
        { publishedAt: '2026-11-01T08:30:00.000Z' },
        { publishedAt: '2026-11-20T12:00:00.000Z' },
      ]),
    ).toBe('2026-11-20T12:00:00.000Z');
  });

  it('resolveEffectivePostDay 取 date 与 revisedAt 中较晚的合法 YYYY-MM-DD', () => {
    expect(resolveEffectivePostDay({ date: '2026-08-20' })).toBe('2026-08-20');
    expect(
      resolveEffectivePostDay({
        date: '2026-08-20T16:00:00.000Z',
        revisedAt: '2026-11-24T09:15:00.000Z',
      }),
    ).toBe('2026-11-24');
    expect(
      resolveEffectivePostDay({
        date: '2026-11-24',
        revisedAt: '2026-11-20T09:15:00.000Z',
      }),
    ).toBe('2026-11-24');
    expect(
      resolveEffectivePostDay({
        date: '2026-11-24',
        revisedAt: 'invalid-date',
      }),
    ).toBe('2026-11-24');
    expect(
      resolveEffectivePostDay({
        date: 'bad',
        revisedAt: '2026-11-25T00:00:00.000Z',
      }),
    ).toBe('2026-11-25');
    expect(resolveEffectivePostDay({ date: 'bad' })).toBe('');
  });

  it('isSubstantiallyRevised 仅当 revisedAt 日期严格晚于 date 日期时为 true', () => {
    expect(isSubstantiallyRevised({ date: '2026-08-20' })).toBe(false);
    expect(
      isSubstantiallyRevised({
        date: '2026-08-20',
        revisedAt: '2026-08-20T23:59:59.000Z',
      }),
    ).toBe(false);
    expect(
      isSubstantiallyRevised({
        date: '2026-08-20',
        revisedAt: '2026-08-19T23:59:59.000Z',
      }),
    ).toBe(false);
    expect(
      isSubstantiallyRevised({
        date: '2026-08-20',
        revisedAt: '2026-08-21T00:00:01.000Z',
      }),
    ).toBe(true);
    expect(isSubstantiallyRevised({ date: 'bad', revisedAt: '2026-08-21' })).toBe(false);
  });

  it('comparePostsByActivityDesc 按有效日期、同日时间戳与同系列顺序排序', () => {
    const olderPostRevisedLater = {
      slug: 'old-revised',
      title: '旧文新修',
      date: '2026-05-01',
      revisedAt: '2026-11-24T10:00:00.000Z',
    };
    const sameDayNewPost = {
      slug: 'new-plain',
      title: '当日新作',
      date: '2026-11-24',
    };
    const sameDayRevisedLater = {
      slug: 'same-day-later',
      title: '当日更晚修订',
      date: '2026-11-24',
      revisedAt: '2026-11-24T15:30:00.000Z',
    };
    const seriesFirst = {
      slug: 'series-a',
      title: '系列第二字头',
      date: '2026-08-20',
      series: '桌面点子',
      seriesOrder: 1,
    };
    const seriesSecond = {
      slug: 'series-b',
      title: '啊排前面但序号在后',
      date: '2026-08-20',
      series: '桌面点子',
      seriesOrder: 2,
    };
    const olderOther = {
      slug: 'other-b',
      title: '更早文章',
      date: '2026-08-19',
      series: '其他系列',
      seriesOrder: 1,
    };

    const sorted = [
      sameDayNewPost,
      olderOther,
      seriesSecond,
      olderPostRevisedLater,
      sameDayRevisedLater,
      seriesFirst,
    ].sort(comparePostsByActivityDesc);

    expect(sorted.map((p) => p.slug)).toEqual([
      'same-day-later',
      'old-revised',
      'new-plain',
      'series-a',
      'series-b',
      'other-b',
    ]);
  });

  it('comparePostsByActivityDesc 在非同系列或缺失 seriesOrder 时回退到中文标题与 slug', () => {
    const items = [
      { slug: 'z-slug', title: '相同标题', date: '2026-09-01', series: 'A', seriesOrder: null },
      { slug: 'a-slug', title: '相同标题', date: '2026-09-01', series: 'A', seriesOrder: 1 },
      { slug: 'other', title: '啊另一系列', date: '2026-09-01', series: 'B', seriesOrder: 99 },
    ];
    expect(items.sort(comparePostsByActivityDesc).map((i) => i.slug)).toEqual([
      'other',
      'a-slug',
      'z-slug',
    ]);
  });
});
