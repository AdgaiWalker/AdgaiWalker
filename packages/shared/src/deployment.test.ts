import { describe, expect, it } from 'vitest';
import {
  findPlacement,
  placementContentAvailable,
  REGISTERED_PLACEMENTS,
  supportsDefaultPublicRunner,
} from './deployment.js';

describe('位置注册表', () => {
  it('只开放文章详情与全站检索问答；已下线位置与未登记位置返回 null', () => {
    expect(REGISTERED_PLACEMENTS.map((p) => p.key)).toEqual(['post-detail', 'site-search']);
    expect(findPlacement('post-detail')?.scopeKind).toBe('post');
    expect(findPlacement('site-search')?.scopeKind).toBe('site');
    expect(findPlacement('home-xiaoying')).toBeNull();
    expect(findPlacement('any-script')).toBeNull();
    expect(supportsDefaultPublicRunner('post-detail')).toBe(true);
    expect(supportsDefaultPublicRunner('site-search')).toBe(true);
    expect(supportsDefaultPublicRunner('home-xiaoying')).toBe(false);
    expect(supportsDefaultPublicRunner('unknown')).toBe(false);
  });

  it.each([
    ['post-detail', 'post-a', ['post-a'], true],
    ['post-detail', 'post-b', ['post-a'], false],
    ['site-search', 'site-public', ['post-a'], true],
    ['site-search', 'site-public', [], false],
    ['site-search', 'other-scope', ['post-a'], false],
    ['home-xiaoying', 'site-public', ['post-a'], false],
  ] as const)('placementContentAvailable(%s, %s) = %s', (key, slug, slugs, expected) => {
    expect(placementContentAvailable(key, slug, [...slugs])).toBe(expected);
  });
});
