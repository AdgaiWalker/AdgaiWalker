import { describe, expect, it } from 'vitest';
import { deriveContentStage, resolveContentGroup, validateProjectMetadata } from './content-ledger.js';
import { missingPublishedPostFields, PUBLISHED_POST_REQUIRED_FIELDS, resolveVisibility } from './content.js';

const FULL_FM: Record<string, unknown> = {
  visibility: 'public', form: 'article', domain: 'product', intent: 'share',
  valueMode: 'utility', aiUsePolicy: { level: 'AI-2' }, updated: '2026-09-15', summary: '摘要',
};

describe('deriveContentStage（PRD §3.4 四阶段判据）', () => {
  it.each([
    [{ visibility: 'draft', missingFields: [], dirty: true }, 'draft'],
    [{ visibility: 'draft', missingFields: ['summary'], dirty: false }, 'draft'],
    [{ visibility: 'private', missingFields: [], dirty: false }, 'draft'],
    [{ visibility: 'private', missingFields: ['summary'], dirty: true }, 'draft'],
    [{ visibility: 'public', missingFields: ['summary'], dirty: false }, 'review'],
    [{ visibility: 'public', missingFields: ['summary'], dirty: true }, 'review'],
    [{ visibility: 'public', missingFields: [], dirty: true }, 'ready'],
    [{ visibility: 'public', missingFields: [], dirty: false }, 'live'],
  ] as const)('deriveContentStage(%j) -> %s', (input, expected) => {
    expect(deriveContentStage({ ...input, missingFields: [...input.missingFields] })).toBe(expected);
  });

  it('与 resolveVisibility / missingPublishedPostFields 同口径', () => {
    expect(deriveContentStage({ visibility: resolveVisibility({ published: false }), missingFields: [], dirty: true })).toBe('draft');
    expect(missingPublishedPostFields({ visibility: 'public' })).toEqual([...PUBLISHED_POST_REQUIRED_FIELDS]);
    const missing = missingPublishedPostFields({ ...FULL_FM, summary: '   ' });
    expect(missing).toEqual(['summary']);
    expect(deriveContentStage({ visibility: 'public', missingFields: missing, dirty: false })).toBe('review');
  });
});

describe('resolveContentGroup & validateProjectMetadata', () => {
  it.each([
    ['project', 'product'],
    ['tool', 'product'],
    ['knowledge', 'article'],
    ['learn', 'article'],
    ['idea', 'idea'],
    ['shop', 'shop'],
    ['something-new', 'article'],
    ['', 'article'],
  ])('resolveContentGroup(%j) -> %s', (type, group) => {
    expect(resolveContentGroup(type)).toBe(group);
  });

  it('validateProjectMetadata 校验项目属性', () => {
    expect(validateProjectMetadata({ status: 'validating', url: 'https://x.test', resources: [{ name: '源码', url: 'https://x.test' }] })).toEqual({ valid: true, errors: [] });
    const bad = validateProjectMetadata({ status: 123, resources: 'not-an-array' });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
  });
});
