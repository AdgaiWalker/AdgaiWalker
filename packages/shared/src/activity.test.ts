import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_KIND_LABELS,
  ACTIVITY_KINDS,
  beforeCursor,
  feedbackTitle,
  filterActivity,
  mergeActivity,
  parseActivityBefore,
  parseActivityKinds,
  parseActivityLimit,
  searchMissTitle,
  visitorTitle,
  type ActivityEvent,
} from './activity.js';

describe('activity 共享契约与纯函数', () => {
  it('只暴露访客提问、读者反馈与搜空词三类信号，拒绝后台操作与已退役类型', () => {
    expect(ACTIVITY_KINDS).toEqual(['visitor', 'feedback', 'search']);
    expect(ACTIVITY_KIND_LABELS).toEqual({
      visitor: '访客提问',
      feedback: '读者反馈',
      search: '搜空词',
    });
    expect(parseActivityKinds('')).toEqual([]);
    expect(parseActivityKinds('visitor,feedback,search,visitor')).toEqual(['visitor', 'feedback', 'search']);
    expect(parseActivityKinds('admin')).toBeNull();
    expect(parseActivityKinds('reminder')).toBeNull();
    expect(parseActivityKinds('review')).toBeNull();
    expect(parseActivityKinds('run')).toBeNull();
  });

  it('searchMissTitle 压缩空白并在 40 字处截断', () => {
    expect(searchMissTitle('  如何   部署\nWalker  ')).toBe('搜索无结果：「如何 部署 Walker」');
    const longQuery = 'a'.repeat(45);
    expect(searchMissTitle(longQuery)).toBe(`搜索无结果：「${'a'.repeat(40)}…」`);
  });

  it('按事实时间倒序归并去重，同刻按 key 稳定排序，支持游标与类型过滤', () => {
    const e1: ActivityEvent = {
      key: 'visitor:1',
      ts: '2026-11-28T01:00:00.000Z',
      kind: 'visitor',
      severity: 'info',
      title: visitorTitle('  如何开始配置？  ', 1),
      detail: '1 轮',
      provenance: { kind: 'visitor', id: '1', ref: null },
    };
    const e2: ActivityEvent = {
      key: 'feedback:2',
      ts: '2026-11-28T02:00:00.000Z',
      kind: 'feedback',
      severity: 'warn',
      title: feedbackTitle('outdated', 'dora-gear', '链接已失效'),
      detail: null,
      provenance: { kind: 'feedback', id: '2', ref: 'dora-gear' },
    };
    const merged = mergeActivity([[e1], [e2, e1]], 10);
    expect(merged.map((x) => x.key)).toEqual(['feedback:2', 'visitor:1']);
    expect(merged[0]!.title).toBe('已过时 · dora-gear：链接已失效');
    expect(filterActivity(merged, ['feedback']).map((x) => x.key)).toEqual(['feedback:2']);
    expect(beforeCursor(merged, '2026-11-28T02:00:00.000Z').map((x) => x.key)).toEqual(['visitor:1']);
  });

  it('严格校验 limit 与 before 参数', () => {
    expect(parseActivityLimit(undefined)).toBe(50);
    expect(parseActivityLimit('20')).toBe(20);
    expect(parseActivityLimit('0')).toBeNull();
    expect(parseActivityLimit('51')).toBeNull();
    expect(parseActivityBefore('2026-11-28T00:00:00.000Z')).toBe('2026-11-28T00:00:00.000Z');
    expect(parseActivityBefore('bad-date')).toBeNull();
  });
});
