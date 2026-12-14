import { describe, expect, it } from 'vitest';
import {
  buildIwalkStreamManifest,
  buildStreamPostUrl,
  findRiverConfluenceForStreamSlug,
  formatStreamSource,
  isValidRiverManifest,
  isValidStreamManifest,
  parseStreamSource,
  STREAM_RIVER_CONTRACT_VERSION,
  type RiverManifest,
  type StreamArticleItem,
} from './stream-river.js';

describe('stream-river/v1 bilateral contract', () => {
  it('parses and formats general <streamId>:<slug> coordinates', () => {
    expect(parseStreamSource('iwalk:ferry-theory')).toEqual({
      streamId: 'iwalk',
      slug: 'ferry-theory',
    });
    expect(parseStreamSource('second-blog:2026/field-note')).toEqual({
      streamId: 'second-blog',
      slug: '2026/field-note',
    });
    expect(formatStreamSource('iwalk', 'ferry-theory')).toBe('iwalk:ferry-theory');

    for (const invalid of [null, undefined, '', 'iwalk', 'iwalk:', ':slug', 'IWALK:slug', 'iwalk:../secret', 'iwalk:a//b']) {
      expect(parseStreamSource(invalid)).toBeNull();
    }
  });

  it('emits deterministic iwalk stream manifest and resolves post URLs', () => {
    const a = buildIwalkStreamManifest();
    const b = buildIwalkStreamManifest();
    expect(a).toEqual(b);
    expect(a.contract).toBe(STREAM_RIVER_CONTRACT_VERSION);
    expect(a.role).toBe('stream');
    expect(a.stream.id).toBe('iwalk');
    expect(a.river.id).toBe('goodloop');
    expect(a.river.manifestUrl).toBe('https://goodloop.si/.well-known/river.json');
    expect(buildStreamPostUrl(a.stream, 'ferry-theory')).toBe('https://www.iwalk.pro/posts/ferry-theory');
  });

  it('validates river manifest fail-closed and looks up stream confluences', () => {
    const manifest: RiverManifest = {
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
          source: 'iwalk:my-first-task',
          streamId: 'iwalk',
          slug: 'my-first-task',
          sourceUrl: 'https://www.iwalk.pro/posts/my-first-task',
        },
      ],
    };

    expect(isValidRiverManifest(manifest)).toBe(true);
    expect(findRiverConfluenceForStreamSlug(manifest, 'iwalk', 'my-first-task')?.doc).toBe('first-task');
    expect(findRiverConfluenceForStreamSlug(manifest, 'iwalk', 'other-slug')).toBeNull();

    const unsafeUrl = structuredClone(manifest);
    unsafeUrl.confluences[0]!.url = 'javascript:alert(1)';
    expect(isValidRiverManifest(unsafeUrl)).toBe(false);

    expect(isValidRiverManifest({ ...manifest, contract: 'stream-river/v999' })).toBe(false);
    expect(isValidRiverManifest({ ...manifest, role: 'stream' })).toBe(false);
  });

  it('validates pullable stream manifests with items[] and rejects malformed digests or unsafe URLs', () => {
    const item: StreamArticleItem = {
      slug: 'ferry-theory',
      title: '渡论构建',
      summary: '摘要',
      url: 'https://www.iwalk.pro/posts/ferry-theory',
      rawMdUrl: 'https://www.iwalk.pro/posts/ferry-theory/index.md',
      sha256: `sha256:${'a'.repeat(64)}`,
      lang: 'zh-CN',
      date: '2026-12-14',
      updated: '2026-12-14',
      tags: ['AI'],
      citable: true,
    };
    const stream = buildIwalkStreamManifest({ items: [item] });
    expect(isValidStreamManifest(stream)).toBe(true);

    const badDigest = buildIwalkStreamManifest({ items: [{ ...item, sha256: 'sha256:not-hex' }] });
    expect(isValidStreamManifest(badDigest)).toBe(false);

    const badUrl = buildIwalkStreamManifest({ items: [{ ...item, rawMdUrl: 'javascript:alert(1)' }] });
    expect(isValidStreamManifest(badUrl)).toBe(false);
  });
});
