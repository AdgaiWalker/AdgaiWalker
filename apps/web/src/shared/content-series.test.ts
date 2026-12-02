import { describe, expect, it } from 'vitest';
import {
  getContextualBacklinkItems,
  getItemsBySeries,
  getOutgoingRelatedItems,
  getSeriesNeighbors,
} from './content-series';

const fixture = [
  { slug: 'a', title: 'A', date: '2026-01-02', series: '设计思考', seriesOrder: 2 },
  { slug: 'b', title: 'B', date: '2026-01-01', series: '设计思考', seriesOrder: 1 },
  { slug: 'd', title: 'D', date: '2026-03-01', series: '' },
];

describe('getItemsBySeries & getSeriesNeighbors', () => {
  it('按 seriesOrder 升序排列同线文章并计算邻篇', () => {
    expect(getItemsBySeries(fixture, '设计思考').map((i) => i.slug)).toEqual(['b', 'a']);
    expect(getSeriesNeighbors(fixture, 'b')).toMatchObject({ prev: null, next: { slug: 'a' } });
    expect(getSeriesNeighbors(fixture, 'a')).toMatchObject({ prev: { slug: 'b' }, next: null });
    expect(getSeriesNeighbors(fixture, 'd')).toEqual({ prev: null, next: null });
  });
});

describe('getContextualBacklinkItems & getOutgoingRelatedItems', () => {
  const corpus = [
    { slug: 'target', title: 'Target', date: '2026-01-01', body: '主动引用 [[out]]', related: ['legacy'] },
    { slug: 'out', title: 'Out', date: '2026-01-02', body: '' },
    { slug: 'legacy', title: 'Legacy', date: '2026-01-03', body: '' },
    { slug: 'citing', title: 'Citing', date: '2026-01-04', body: '此处直接引用 [[target|目标文章]] 来佐证。' },
    { slug: 'neighbor', title: 'Neighbor', date: '2026-01-05', body: '同系列引用 [[target]]。' },
  ];

  it('拆分被谁引用与延伸阅读并排除上下篇', () => {
    const exclude = new Set(['neighbor']);
    const backlinks = getContextualBacklinkItems(corpus, 'target', exclude);
    expect(backlinks.map((b) => b.item.slug)).toEqual(['citing']);
    expect(backlinks[0]!.snippet).toBe('此处直接引用 目标文章 来佐证。');
    expect(getOutgoingRelatedItems(corpus, 'target', exclude).map((o) => o.slug)).toEqual(['out', 'legacy']);
  });
});
