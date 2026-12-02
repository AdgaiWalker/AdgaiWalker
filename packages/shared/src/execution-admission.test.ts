import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_DEADLINE_MS,
  BACKGROUND_QUEUE_LIMIT,
  MODEL_SLOT_LIMIT,
  PUBLIC_CLAIM_STREAK_LIMIT,
  PUBLIC_DEADLINE_MS,
  PUBLIC_QUEUE_LIMIT,
  admissionDeadline,
  denialReason,
  nextPublicStreak,
  queueAdmission,
  selectClaim,
  slotOccupied,
} from './execution-admission.js';

describe('执行调度准入', () => {
  it('单槽、队列和含排队的截止时间使用唯一配置', () => {
    expect(MODEL_SLOT_LIMIT).toBe(1);
    expect(PUBLIC_QUEUE_LIMIT).toBe(3);
    expect(BACKGROUND_QUEUE_LIMIT).toBe(10);
    expect(PUBLIC_DEADLINE_MS).toBe(15_000);
    expect(BACKGROUND_DEADLINE_MS).toBe(120_000);
    expect(PUBLIC_CLAIM_STREAK_LIMIT).toBeGreaterThan(0);
    expect(slotOccupied(0)).toBe(false);
    expect(slotOccupied(MODEL_SLOT_LIMIT)).toBe(true);
    const now = 1_000_000;
    expect(admissionDeadline('public', now, null)).toBe(now + PUBLIC_DEADLINE_MS);
    expect(admissionDeadline('public', now, now + PUBLIC_DEADLINE_MS + 1)).toBe(now + PUBLIC_DEADLINE_MS);
    expect(admissionDeadline('admin', now, null)).toBe(now + BACKGROUND_DEADLINE_MS);
    expect(admissionDeadline('system', now, now - 1)).toBe(now - 1);
    expect(queueAdmission({ lane: 'public', waiting: PUBLIC_QUEUE_LIMIT - 1, deadline: now + 1, now })).toEqual({ ok: true });
    expect(queueAdmission({ lane: 'public', waiting: PUBLIC_QUEUE_LIMIT, deadline: now + 1, now }).ok).toBe(false);
    expect(queueAdmission({ lane: 'background', waiting: BACKGROUND_QUEUE_LIMIT, deadline: now + 1, now }).ok).toBe(false);
    expect(queueAdmission({ lane: 'public', waiting: 0, deadline: now, now }).ok).toBe(false);
  });

  it('有后台等待时，连续公共领取达到上限后下一次让行', () => {
    const waiters = [
      { id: 'background', lane: 'background' as const, createdAt: 1 },
      { id: 'public-old', lane: 'public' as const, createdAt: 2 },
      { id: 'public-new', lane: 'public' as const, createdAt: 3 },
    ];
    expect(selectClaim({ waiters, consecutivePublicClaims: PUBLIC_CLAIM_STREAK_LIMIT - 1 })?.id).toBe('public-old');
    expect(selectClaim({ waiters, consecutivePublicClaims: PUBLIC_CLAIM_STREAK_LIMIT })?.id).toBe('background');
    expect(selectClaim({ waiters: waiters.filter((r) => r.lane === 'public'), consecutivePublicClaims: PUBLIC_CLAIM_STREAK_LIMIT })?.id).toBe('public-old');
    expect(nextPublicStreak('public', PUBLIC_CLAIM_STREAK_LIMIT)).toBe(PUBLIC_CLAIM_STREAK_LIMIT + 1);
    expect(nextPublicStreak('background', PUBLIC_CLAIM_STREAK_LIMIT)).toBe(0);
  });

  it.each([
    [{}, '当前请求不允许执行'],
    [{ grantPatch: { revokedAt: '2026-09-22T00:00:00.000Z' } }, '授权已撤销，拒绝执行'],
    [{ grantNull: true }, '授权已撤销，拒绝执行'],
    [{ grantPatch: { expiresAt: '2000-01-01T00:00:00.000Z' } }, '授权已过期，拒绝执行'],
    [{ resourceId: 'other' }, '授权已超出原范围，拒绝执行'],
  ] as const)('denialReason 撤销/过期/越范围判定: %o', (patch: { grantPatch?: Record<string, string>; grantNull?: boolean; resourceId?: string }, expected) => {
    const grant = { revokedAt: null as string | null, expiresAt: '2099-01-01T00:00:00.000Z', resourceScope: { kind: 'agent', ids: ['agent-a'] } };
    const result = denialReason({
      expectsGrant: true,
      grant: patch.grantNull ? null : { ...grant, ...patch.grantPatch },
      resourceKind: 'agent',
      resourceId: patch.resourceId ?? 'agent-a',
      now: Date.parse('2026-09-22T00:00:00.000Z'),
    });
    expect(result).toBe(expected);
  });
});
