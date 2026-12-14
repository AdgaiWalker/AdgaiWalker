import { describe, expect, it } from 'vitest';
import {
  isLiveRevisionNewer,
  isValidLiveContentBodiesPayload,
  isValidLiveContentIndexPayload,
  LIVE_CONTENT_BODIES_SCHEMA,
  LIVE_CONTENT_INDEX_SCHEMA,
  projectPublicContentItem,
  toLiveIndexItem,
} from './live-content.js';

describe('live-content shared contract', () => {
  it('filters out draft/private docs and projects public items cleanly', () => {
    expect(
      projectPublicContentItem({
        slug: 'secret-note',
        raw: '---\ntitle: Secret\nvisibility: private\n---\nBody',
        data: { title: 'Secret', visibility: 'private' },
        content: 'Body',
      }),
    ).toBeNull();

    const item = projectPublicContentItem({
      slug: 'video-note',
      raw: '---\ntitle: Demo\ndate: 2026-12-14\nvisibility: public\n---\n![clip](https://media.iwalk.pro/media/videos/a.mp4#poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2Fposters%2Fp.webp)',
      data: { title: 'Demo', date: '2026-12-14', visibility: 'public', type: 'knowledge' },
      content: '![clip](https://media.iwalk.pro/media/videos/a.mp4#poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2Fposters%2Fp.webp)',
    });
    expect(item).not.toBeNull();
    expect(item!.image).toBe('https://media.iwalk.pro/media/posters/p.webp');
    const idx = toLiveIndexItem(item!);
    expect(idx.body).toBe('');
    expect(idx.readingMinutes).toBeGreaterThanOrEqual(1);
  });

  it('compares live vs build revisions monotonically without rolling back newer Vercel builds', () => {
    const build = {
      revision: 'commit-a',
      commitAt: '2026-12-14T11:30:00+08:00',
      generatedAt: '2026-12-14T11:31:00+08:00',
    };

    // Same commit -> skip
    expect(isLiveRevisionNewer({ revision: 'commit-a', commitAt: build.commitAt, generatedAt: '2026-12-14T12:00:00+08:00' }, build)).toBe(false);

    // Newer commit on R2 -> apply immediately
    expect(
      isLiveRevisionNewer(
        { revision: 'commit-b', commitAt: '2026-12-14T11:35:00+08:00', generatedAt: '2026-12-14T11:35:02+08:00' },
        build,
      ),
    ).toBe(true);

    // Older stale R2 behind newer Vercel build -> reject
    expect(
      isLiveRevisionNewer(
        { revision: 'commit-old', commitAt: '2026-12-14T11:00:00+08:00', generatedAt: '2026-12-14T11:00:05+08:00' },
        build,
      ),
    ).toBe(false);
  });

  it('validates index and bodies payloads fail-closed', () => {
    expect(
      isValidLiveContentIndexPayload({
        schema: LIVE_CONTENT_INDEX_SCHEMA,
        revision: 'abc123',
        commitAt: '2026-12-14T11:40:00Z',
        generatedAt: '2026-12-14T11:40:01Z',
        items: [{ slug: 'hi', title: 'Hi', type: 'knowledge', visibility: 'public' }],
      }),
    ).toBe(true);

    // Non-public item in live index must be rejected
    expect(
      isValidLiveContentIndexPayload({
        schema: LIVE_CONTENT_INDEX_SCHEMA,
        revision: 'abc123',
        commitAt: '2026-12-14T11:40:00Z',
        generatedAt: '2026-12-14T11:40:01Z',
        items: [{ slug: 'hi', title: 'Hi', type: 'knowledge', visibility: 'draft' }],
      }),
    ).toBe(false);

    expect(
      isValidLiveContentBodiesPayload({
        schema: LIVE_CONTENT_BODIES_SCHEMA,
        revision: 'abc123',
        commitAt: '2026-12-14T11:40:00Z',
        generatedAt: '2026-12-14T11:40:01Z',
        bodies: { hi: 'Hello world' },
      }),
    ).toBe(true);
  });
});
