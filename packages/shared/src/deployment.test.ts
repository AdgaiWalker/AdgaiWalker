import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIN_FREE_MEMORY_MB,
  findPlacement,
  memoryHeadroomOk,
  parseDeploymentSave,
  parseGeneration,
  placementContentAvailable,
  REGISTERED_PLACEMENTS,
  resolveMinFreeMemoryMb,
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

describe('parseDeploymentSave 与 parseGeneration', () => {
  const valid = {
    placementKey: 'post-detail',
    scopeSlug: 'a-post',
    members: [{ agentRevisionId: 'rev-1', isDefault: true }, { agentRevisionId: 'rev-2', isDefault: false }],
    expectedGeneration: null,
  };

  it('合法请求通过；expectedGeneration 接受正整数或 null', () => {
    const parsed = parseDeploymentSave(valid);
    expect(parsed?.placementKey).toBe('post-detail');
    expect(parsed?.members).toHaveLength(2);
    expect(parsed?.deploymentId).toBeNull();
    expect(parseDeploymentSave({ ...valid, expectedGeneration: 3 })?.expectedGeneration).toBe(3);
  });

  it.each([
    { ...valid, placementKey: 'home-xiaoying', scopeSlug: 'site-public' },
    { ...valid, hack: true },
    { ...valid, placementKey: 'any-script' },
    { ...valid, scopeSlug: '  ' },
    { ...valid, members: [] },
    { ...valid, members: [{ agentRevisionId: '', isDefault: true }] },
    { ...valid, members: [{ agentRevisionId: 'r' }] },
    { ...valid, expectedGeneration: 0 },
    { ...valid, expectedGeneration: 1.5 },
    { ...valid, expectedGeneration: '1' },
    'x',
    null,
  ])('非法保存请求拒绝: %o', (payload) => {
    expect(parseDeploymentSave(payload)).toBeNull();
  });

  it('parseGeneration 只接受整数 expectedGeneration', () => {
    expect(parseGeneration({ expectedGeneration: 2 })).toBe(2);
    for (const bad of [{}, { expectedGeneration: '2' }, null]) {
      expect(parseGeneration(bad)).toBeNull();
    }
  });
});

describe('内存余量门禁', () => {
  it('resolveMinFreeMemoryMb 默认与覆盖', () => {
    expect(resolveMinFreeMemoryMb({})).toBe(DEFAULT_MIN_FREE_MEMORY_MB);
    expect(resolveMinFreeMemoryMb({ WALKER_MEMORY_HEADROOM_MB: '256' })).toBe(256);
    expect(resolveMinFreeMemoryMb({ WALKER_MEMORY_HEADROOM_MB: 'bad' })).toBe(DEFAULT_MIN_FREE_MEMORY_MB);
  });

  it('memoryHeadroomOk 放行与阻塞阈值', () => {
    const minBytes = DEFAULT_MIN_FREE_MEMORY_MB * 1024 * 1024;
    expect(memoryHeadroomOk(minBytes, minBytes).ok).toBe(true);
    const blocked = memoryHeadroomOk(minBytes - 1, minBytes);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toContain('MB');
  });
});
