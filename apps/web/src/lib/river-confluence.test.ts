import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildIwalkStreamManifest,
  findRiverConfluenceForStreamSlug,
  IWALK_STREAM_ID,
  STREAM_RIVER_CONTRACT_VERSION,
  type RiverManifest,
} from '@walker/shared/goodloop';
import { loadRiverManifest, resetRiverConfluenceCacheForTest } from './river-confluence';

const SAMPLE_MANIFEST: RiverManifest = {
  contract: STREAM_RIVER_CONTRACT_VERSION,
  role: 'river',
  river: {
    id: 'goodloop',
    name: 'Goodloop',
    origin: 'https://goodloop.si',
    manifestUrl: 'https://goodloop.si/.well-known/river.json',
    docBase: 'start',
  },
  streams: [buildIwalkStreamManifest().stream],
  confluences: [
    {
      doc: 'first-task',
      title: '首课',
      url: 'https://goodloop.si/start/first-task',
      groupId: 'beginner',
      groupTitle: '入门',
      groupPath: ['Prompt 手册', '入门'],
      source: 'iwalk:ferry-theory',
      streamId: 'iwalk',
      slug: 'ferry-theory',
      sourceUrl: 'https://www.iwalk.pro/posts/ferry-theory',
    },
  ],
};

afterEach(() => {
  resetRiverConfluenceCacheForTest();
});

describe('river-confluence loader', () => {
  it('fetches once, caches valid river manifest, and finds matching slug', async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 }));
    const first = await loadRiverManifest(mockFetch);
    const second = await loadRiverManifest(mockFetch);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(first).toEqual(SAMPLE_MANIFEST);
    expect(second).toBe(first);
    expect(findRiverConfluenceForStreamSlug(first!, IWALK_STREAM_ID, 'ferry-theory')?.groupPath).toEqual([
      'Prompt 手册',
      '入门',
    ]);
  });

  it('fails open to null on network error, non-200 status, or invalid manifest', async () => {
    const errFetch = vi.fn(async () => {
      throw new Error('network down');
    });
    expect(await loadRiverManifest(errFetch)).toBeNull();

    resetRiverConfluenceCacheForTest();
    const badFetch = vi.fn(async () => new Response(JSON.stringify({ contract: 'wrong' }), { status: 200 }));
    expect(await loadRiverManifest(badFetch)).toBeNull();
  });
});
