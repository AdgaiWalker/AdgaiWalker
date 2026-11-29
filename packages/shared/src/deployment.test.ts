import { describe, expect, it } from 'vitest';
import {
  findPlacement,
  parseDeploymentSave,
  parseGeneration,
  placementContentAvailable,
  REGISTERED_PLACEMENTS,
  supportsDefaultPublicRunner,
} from './deployment.js';

describe('位置注册表', () => {
  it('只开放文章详情与全站检索问答；已下线的首页小影与未登记位置返回 null', () => {
    expect(REGISTERED_PLACEMENTS.map((p) => p.key)).toEqual(['post-detail', 'site-search']);
    expect(findPlacement('post-detail')?.scopeKind).toBe('post');
    expect(findPlacement('site-search')?.scopeKind).toBe('site');
    expect(findPlacement('home-xiaoying')).toBeNull();
    expect(findPlacement('any-script')).toBeNull();
  });

  it('supportsDefaultPublicRunner 只放行 post-detail 与 site-search', () => {
    expect(supportsDefaultPublicRunner('post-detail')).toBe(true);
    expect(supportsDefaultPublicRunner('site-search')).toBe(true);
    expect(supportsDefaultPublicRunner('home-xiaoying')).toBe(false);
    expect(supportsDefaultPublicRunner('unknown')).toBe(false);
  });

  it('文章位置只认对应已核验公开 slug；全站检索问答只在公开快照非空时开放', () => {
    expect(placementContentAvailable('post-detail', 'post-a', ['post-a'])).toBe(true);
    expect(placementContentAvailable('post-detail', 'post-b', ['post-a'])).toBe(false);
    expect(placementContentAvailable('site-search', 'site-public', ['post-a'])).toBe(true);
    expect(placementContentAvailable('site-search', 'site-public', [])).toBe(false);
    expect(placementContentAvailable('site-search', 'other-scope', ['post-a'])).toBe(false);
    expect(placementContentAvailable('home-xiaoying', 'site-public', ['post-a'])).toBe(false);
  });
});

describe('parseDeploymentSave', () => {
  const valid = {
    placementKey: 'post-detail',
    scopeSlug: 'a-post',
    members: [
      { agentRevisionId: 'rev-1', isDefault: true },
      { agentRevisionId: 'rev-2', isDefault: false },
    ],
    expectedGeneration: null,
  };

  it('合法请求通过；deploymentId 缺省为 null', () => {
    const parsed = parseDeploymentSave(valid);
    expect(parsed?.placementKey).toBe('post-detail');
    expect(parsed?.members).toHaveLength(2);
    expect(parsed?.deploymentId).toBeNull();
  });

  it('已下线位置 home-xiaoying 一律拒绝保存', () => {
    expect(parseDeploymentSave({ ...valid, placementKey: 'home-xiaoying', scopeSlug: 'site-public' })).toBeNull();
  });

  it('未知字段、未登记位置、空 slug、空成员、坏成员都拒绝', () => {
    expect(parseDeploymentSave({ ...valid, hack: true })).toBeNull();
    expect(parseDeploymentSave({ ...valid, placementKey: 'any-script' })).toBeNull();
    expect(parseDeploymentSave({ ...valid, scopeSlug: '  ' })).toBeNull();
    expect(parseDeploymentSave({ ...valid, members: [] })).toBeNull();
    expect(parseDeploymentSave({ ...valid, members: [{ agentRevisionId: '', isDefault: true }] })).toBeNull();
    expect(parseDeploymentSave({ ...valid, members: [{ agentRevisionId: 'r' }] })).toBeNull();
    expect(parseDeploymentSave('x')).toBeNull();
    expect(parseDeploymentSave(null)).toBeNull();
  });

  it('expectedGeneration 只接受正整数或 null', () => {
    expect(parseDeploymentSave({ ...valid, expectedGeneration: 3 })?.expectedGeneration).toBe(3);
    expect(parseDeploymentSave({ ...valid, expectedGeneration: 0 })).toBeNull();
    expect(parseDeploymentSave({ ...valid, expectedGeneration: 1.5 })).toBeNull();
    expect(parseDeploymentSave({ ...valid, expectedGeneration: '1' })).toBeNull();
  });
});

describe('parseGeneration', () => {
  it('只接受整数 expectedGeneration', () => {
    expect(parseGeneration({ expectedGeneration: 2 })).toBe(2);
    expect(parseGeneration({})).toBeNull();
    expect(parseGeneration({ expectedGeneration: '2' })).toBeNull();
    expect(parseGeneration(null)).toBeNull();
  });
});
