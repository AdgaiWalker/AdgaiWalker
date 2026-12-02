import { describe, expect, it } from 'vitest';
import {
  ADMIN_API_ROUTES,
  PUBLIC_API_ROUTES,
  parseIntakeStreamEvent,
} from './api-contract.js';

describe('api-contract（前后端线协议 SSOT）', () => {
  it('parseIntakeStreamEvent 严格校验流式帧结构', () => {
    expect(parseIntakeStreamEvent({ type: 'delta', delta: '先列大纲' })).toEqual({
      type: 'delta',
      delta: '先列大纲',
    });
    expect(
      parseIntakeStreamEvent({
        type: 'done',
        result: {
          clueId: 'c1',
          nextStep: '先列大纲',
          bucketId: 'writing',
          aiUsedFlag: true,
          poolStatus: 'candidate',
        },
      }),
    ).toMatchObject({ type: 'done', result: { clueId: 'c1', bucketId: 'writing' } });
    expect(
      parseIntakeStreamEvent({ type: 'error', code: 'rate-limited', message: '请稍后' }),
    ).toEqual({ type: 'error', code: 'rate-limited', message: '请稍后' });

    expect(parseIntakeStreamEvent(null)).toBeNull();
    expect(parseIntakeStreamEvent({ type: 'delta' })).toBeNull();
    expect(parseIntakeStreamEvent({ type: 'done', result: { clueId: 'c1' } })).toBeNull();
    expect(parseIntakeStreamEvent({ type: 'unknown' })).toBeNull();
  });

  it('路由构造器对 slug 与 query 参数安全编码', () => {
    expect(PUBLIC_API_ROUTES.likes('/posts/design-principles')).toBe(
      '/likes?path=%2Fposts%2Fdesign-principles',
    );
    expect(PUBLIC_API_ROUTES.assistantPlacement('site-search', 'site-public')).toBe(
      '/assistant/placements/site-search/site-public',
    );
    expect(ADMIN_API_ROUTES.contentDetail('a/b')).toBe('/admin/content/a%2Fb');
    expect(ADMIN_API_ROUTES.contentExport()).toBe('/admin/content/export');
    expect(ADMIN_API_ROUTES.contentExport('slug 1')).toBe('/admin/content/export?slug=slug%201');
    expect(ADMIN_API_ROUTES.contentExport({ series: '桌面点子', format: 'markdown' })).toBe(
      '/admin/content/export?series=%E6%A1%8C%E9%9D%A2%E7%82%B9%E5%AD%90&format=markdown',
    );
    expect(ADMIN_API_ROUTES.contentExport({ slug: 'a', format: 'bundle' })).toBe(
      '/admin/content/export?slug=a&format=bundle',
    );
    expect(ADMIN_API_ROUTES.contentExport({})).toBe('/admin/content/export');
    expect(ADMIN_API_ROUTES.contentSeries).toBe('/admin/content/series');
  });
});
