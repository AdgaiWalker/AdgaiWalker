import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIVE_CONTENT_BODIES_SCHEMA, LIVE_CONTENT_INDEX_SCHEMA } from '@walker/shared';
import { getPostBySlug, resetContentIndexToStatic } from '../content';
import { getPostBodyBySlug, resetContentBodiesToStatic } from '../content-bodies';
import { resetLiveContentSyncStateForTest, syncLiveContent } from './live-content';

afterEach(() => {
  vi.restoreAllMocks();
  resetContentIndexToStatic();
  resetContentBodiesToStatic();
  resetLiveContentSyncStateForTest();
});

describe('live-content browser sync', () => {
  it('applies newer R2 revision immediately and skips fetch when already at same revision', async () => {
    resetLiveContentSyncStateForTest({
      revision: 'old-commit',
      commitAt: '2026-12-14T10:00:00+08:00',
      generatedAt: '2026-12-14T10:00:05+08:00',
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('live/content-index.json')) {
        return new Response(
          JSON.stringify({
            schema: LIVE_CONTENT_INDEX_SCHEMA,
            revision: 'new-commit-999',
            commitAt: '2026-12-14T11:50:00+08:00',
            generatedAt: '2026-12-14T11:50:01+08:00',
            items: [
              {
                slug: 'instant-r2-post',
                title: '1 秒生效测试文章',
                date: '2026-12-14',
                updated: '2026-12-14',
                type: 'knowledge',
                summary: '摘要',
                body: '',
                tags: [],
                visibility: 'public',
                published: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('live/content-bodies.json')) {
        return new Response(
          JSON.stringify({
            schema: LIVE_CONTENT_BODIES_SCHEMA,
            revision: 'new-commit-999',
            commitAt: '2026-12-14T11:50:00+08:00',
            generatedAt: '2026-12-14T11:50:01+08:00',
            bodies: {
              'instant-r2-post': '刚改完 1 秒就能看到的新正文！',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const updated = await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true });
    expect(updated).toBe(true);
    expect(getPostBySlug('instant-r2-post')?.title).toBe('1 秒生效测试文章');
    expect(getPostBodyBySlug('instant-r2-post')).toBe('刚改完 1 秒就能看到的新正文！');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 同一 revision 再次检查时，不应再次拉取 bodies
    const second = await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true });
    expect(second).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('ignores stale R2 snapshot when static build is newer', async () => {
    resetLiveContentSyncStateForTest({
      revision: 'newer-vercel-commit',
      commitAt: '2026-12-14T12:00:00+08:00',
      generatedAt: '2026-12-14T12:01:00+08:00',
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          schema: LIVE_CONTENT_INDEX_SCHEMA,
          revision: 'stale-r2-commit',
          commitAt: '2026-12-14T11:00:00+08:00',
          generatedAt: '2026-12-14T11:00:01+08:00',
          items: [
            {
              slug: 'stale-post',
              title: '旧快照',
              date: '2026-12-14',
              updated: '2026-12-14',
              type: 'knowledge',
              summary: '旧',
              body: '',
              tags: [],
              visibility: 'public',
              published: true,
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const updated = await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true });
    expect(updated).toBe(false);
    expect(getPostBySlug('stale-post')).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
