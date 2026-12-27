import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIVE_CONTENT_BODIES_SCHEMA,
  LIVE_CONTENT_INDEX_SCHEMA,
  LIVE_CONTENT_META_SCHEMA,
} from '@walker/shared/content';
import { getPostBySlug, resetContentIndexToStatic } from '../content';
import { getPostBodyBySlug, resetContentBodiesToStatic } from '../content-bodies';
import { resetLiveContentSyncStateForTest, syncLiveContent } from './live-content';

afterEach(() => {
  vi.restoreAllMocks();
  resetContentIndexToStatic();
  resetContentBodiesToStatic();
  resetLiveContentSyncStateForTest();
});

describe('live-content browser sync (meta pointer + parallel 1-RTT + hash skip)', () => {
  it('checks tiny live/meta.json first, fetches index+bodies in parallel when newer, and skips bodies on title-only updates', async () => {
    resetLiveContentSyncStateForTest({
      revision: 'commit-1',
      commitAt: '2026-12-14T10:00:00+08:00',
      generatedAt: '2026-12-14T10:00:30+08:00',
      recentCommits: ['commit-1'],
    });

    let activeMeta = {
      schema: LIVE_CONTENT_META_SCHEMA,
      revision: 'commit-2',
      commitAt: '2026-12-14T10:00:00+08:00', // 与 commit-1 同秒提交，但 recentCommits 含 commit-1
      generatedAt: '2026-12-14T10:00:01+08:00',
      recentCommits: ['commit-2', 'commit-1'],
      indexHash: 'idx-hash-2',
      bodiesHash: 'body-hash-2',
      translationsHashes: { en: 'en-hash-0' },
    };
    let activeTitle = '1 秒生效测试文章';

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('live/meta.json')) {
        return new Response(JSON.stringify(activeMeta), { status: 200 });
      }
      if (url.includes('live/content-index.json')) {
        return new Response(
          JSON.stringify({
            schema: LIVE_CONTENT_INDEX_SCHEMA,
            revision: activeMeta.revision,
            commitAt: activeMeta.commitAt,
            generatedAt: activeMeta.generatedAt,
            items: [
              {
                slug: 'instant-r2-post',
                title: activeTitle,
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
          { status: 200 },
        );
      }
      if (url.includes('live/content-bodies.json')) {
        return new Response(
          JSON.stringify({
            schema: LIVE_CONTENT_BODIES_SCHEMA,
            revision: 'commit-2',
            commitAt: activeMeta.commitAt,
            generatedAt: activeMeta.generatedAt,
            bodies: { 'instant-r2-post': '刚改完 1 秒就能看到的新正文！' },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    // 第 1 次：同秒 commit-2 仍借由 recentCommits 判定更新，拉取 meta + index + bodies（3 次）
    expect(await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true })).toBe(true);
    expect(getPostBySlug('instant-r2-post')?.title).toBe('1 秒生效测试文章');
    expect(getPostBodyBySlug('instant-r2-post')).toBe('刚改完 1 秒就能看到的新正文！');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 第 2 次（稳态）：仅拉取 280B meta.json，零额外请求
    expect(await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true })).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 第 3 次（仅改标题，bodiesHash 不变）：仅拉取 meta + index，跳过 98KB bodies！
    activeMeta = {
      ...activeMeta,
      revision: 'commit-3',
      recentCommits: ['commit-3', 'commit-2', 'commit-1'],
      indexHash: 'idx-hash-3',
    };
    activeTitle = '仅改标题免重拉正文';
    expect(await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true })).toBe(true);
    expect(getPostBySlug('instant-r2-post')?.title).toBe('仅改标题免重拉正文');
    expect(fetchMock).toHaveBeenCalledTimes(6); // 仅增 meta + index（+2，未拉 bodies）
  });

  it('ignores stale R2 meta when Vercel static build is a descendant commit', async () => {
    resetLiveContentSyncStateForTest({
      revision: 'commit-newer',
      commitAt: '2026-12-14T12:00:00+08:00',
      generatedAt: '2026-12-14T12:01:00+08:00',
      recentCommits: ['commit-newer', 'commit-stale'],
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          schema: LIVE_CONTENT_META_SCHEMA,
          revision: 'commit-stale',
          commitAt: '2026-12-14T12:00:00+08:00',
          generatedAt: '2026-12-14T12:05:00+08:00',
          recentCommits: ['commit-stale'],
          indexHash: 'old',
          bodiesHash: 'old',
          translationsHashes: {},
        }),
        { status: 200 },
      ),
    );

    expect(await syncLiveContent({ origin: 'https://media.iwalk.pro', force: true })).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
