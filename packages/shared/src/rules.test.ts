import { describe, expect, it } from 'vitest';
import {
  assertClueBody,
  consumesGuestQuota,
  isValidClueBody,
  matchNextStepBucket,
  ruleNextStep,
} from './nextstep.js';
import { expandWikiLinks, resolveVisibility } from './content.js';
import {
  FEATURE_FAIL_CODES,
  FEATURE_KEYS,
  GUEST_INTAKE_QUOTA,
  RATE_LIMITS,
  RATE_WINDOW_MINUTES,
  isFeatureKey,
  mergeFailCodeCounts,
  normalizeFeatureFailCode,
} from './feature-contracts.js';

describe('线索与配额规则', () => {
  it.each([
    ['', false],
    ['   ', false],
    ['a', true],
    ['  hi  ', true],
    ['你好', true],
    ['  学AI入门  ', true],
  ])('isValidClueBody(%j) -> %s', (body, ok) => {
    expect(isValidClueBody(body)).toBe(ok);
  });

  it.each([
    ['hi', false],
    ['你好', false],
    ['你好呀', false],
    ['你好呀！', true],
    ['怎么做AI应用', true],
  ])('consumesGuestQuota(%j) -> %s', (body, ok) => {
    expect(consumesGuestQuota(body)).toBe(ok);
  });

  it('空正文 assertClueBody 抛 validation-error', () => {
    expect(() => assertClueBody('')).toThrow(/validation-error/);
    expect(() => assertClueBody('   ')).toThrow(/validation-error/);
    expect(() => assertClueBody('a')).not.toThrow();
  });
});

describe('规则 nextStep 与内容工具', () => {
  it.each([
    ['想学AI入门', 'learn-ai'],
    ['写公众号文案', 'writing'],
    ['改页面有 bug', 'coding'],
    ['做报名表单', 'form'],
    ['重复加班提效', 'productivity'],
    ['随便说说', 'default'],
  ] as const)('ruleNextStep(%j) -> %s 且非空', (body, expectedBucket) => {
    expect(matchNextStepBucket(body)).toBe(expectedBucket);
    expect(ruleNextStep(body).nextStep.trim().length).toBeGreaterThanOrEqual(4);
  });

  it('resolveVisibility 与 expandWikiLinks', () => {
    expect(resolveVisibility({ published: false })).toBe('draft');
    expect(resolveVisibility({ visibility: 'public' })).toBe('public');
    const known: Record<string, string> = { 'ferry-theory': '/posts/ferry-theory' };
    expect(
      expandWikiLinks('见 [[ferry-theory|Ferry]] 与 [[nl|自然语言]]。', (slug) => known[slug]),
    ).toBe('见 [Ferry](/posts/ferry-theory) 与 自然语言。');
  });
});

describe('feature_key / 限流 / failCode SSOT', () => {
  it('关键配置与词表一致', () => {
    expect(isFeatureKey('match.intake')).toBe(true);
    expect(isFeatureKey('seed.promote')).toBe(true);
    expect(FEATURE_KEYS['content.feedback']).toBeTruthy();
    expect(RATE_LIMITS).toMatchObject({ guestPerWindow: 20, userPerWindow: 60, windowSeconds: 600 });
    expect(RATE_WINDOW_MINUTES).toBe(10);
    expect(GUEST_INTAKE_QUOTA).toBe(15);
    expect(FEATURE_FAIL_CODES).toMatchObject({
      guestQuotaExceeded: 'guest-quota-exceeded',
      validationError: 'validation-error',
      rateLimited: 'rate-limited',
      storageUnavailable: 'storage-unavailable',
      missingClue: 'missing-clue',
    });
  });

  it('normalize / merge 历史 snake 并入 kebab', () => {
    expect(normalizeFeatureFailCode('quota_exceeded')).toBe('guest-quota-exceeded');
    expect(normalizeFeatureFailCode('rate_limited')).toBe('rate-limited');
    expect(
      mergeFailCodeCounts({ quota_exceeded: 2, 'guest-quota-exceeded': 3, validation_error: 1 }),
    ).toEqual({ 'guest-quota-exceeded': 5, 'validation-error': 1 });
  });
});
