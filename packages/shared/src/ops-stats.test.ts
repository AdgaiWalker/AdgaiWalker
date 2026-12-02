import { describe, expect, it } from 'vitest';
import { countAnswers, countAsks, rateOrNull, resolveStatsWindow, summarizeUsage } from './ops-stats.js';

describe('运营统计纯函数（O06）', () => {
  it('提问去重与重生成分离计数', () => {
    expect(countAsks({
      visitorMessageIds: ['m1', 'm1', 'm2'], conversationIds: ['c1', 'c1'], turnIds: ['t1', 't1'], attemptCountByTurn: [1],
    })).toMatchObject({ visitorMessages: 2, conversations: 1, turns: 1, regenerationAttempts: 0 });

    const base = { visitorMessageIds: ['m1'], conversationIds: ['c1'], turnIds: ['t1'] };
    const once = countAsks({ ...base, attemptCountByTurn: [1] });
    const regen = countAsks({ ...base, attemptCountByTurn: [4] });
    expect([regen.visitorMessages, regen.conversations, regen.turns]).toEqual([once.visitorMessages, once.conversations, once.turns]);
    expect(regen.regenerationAttempts).toBe(3);
  });

  it('回答状态分档（成功/降级/失败/未知）与交付确认独立', () => {
    const f1 = countAnswers({
      assistantMessages: [],
      runs: [
        { state: 'SUCCEEDED', aiUsedFlag: true, degradeReason: null },
        { state: 'SUCCEEDED', aiUsedFlag: false, degradeReason: 'ai-disabled' },
        { state: 'FAILED', aiUsedFlag: null, degradeReason: null },
        { state: 'CANCELLED', aiUsedFlag: null, degradeReason: null },
        { state: 'UNKNOWN', aiUsedFlag: null, degradeReason: null },
      ],
    });
    expect(f1).toMatchObject({ succeeded: 1, degraded: 1, failed: 2, unknown: 1 });
    expect(f1.succeeded + f1.degraded + f1.failed + f1.unknown).toBe(5);
    expect(countAnswers({ assistantMessages: [], runs: [{ state: 'SUCCEEDED', aiUsedFlag: null, degradeReason: null }] })).toMatchObject({ succeeded: 0, unknown: 1 });

    const f2 = countAnswers({
      assistantMessages: [{ delivery: 'ack' }, { delivery: 'sent' }, { delivery: 'pending' }],
      runs: Array.from({ length: 3 }, () => ({ state: 'SUCCEEDED', aiUsedFlag: true, degradeReason: null })),
    });
    expect(f2).toMatchObject({ succeeded: 3, deliveryAck: 1, deliveryUnconfirmed: 2 });
  });

  it('用量汇总区分未测到(null)与测到(0)', () => {
    expect(summarizeUsage([{ tokensIn: null, tokensOut: null }, { tokensIn: null, tokensOut: null }])).toMatchObject({
      runs: 2, runsWithUsage: 0, coverage: 0, tokensIn: null, tokensOut: null, totalTokens: null,
    });
    expect(summarizeUsage([])).toMatchObject({ coverage: null, totalTokens: null });
    expect(summarizeUsage([{ tokensIn: 100, tokensOut: 50 }, { tokensIn: null, tokensOut: null }])).toMatchObject({
      runs: 2, runsWithUsage: 1, coverage: 0.5, tokensIn: 100, tokensOut: 50, totalTokens: 150,
    });
    expect(summarizeUsage([{ tokensIn: 0, tokensOut: 0 }])).toMatchObject({ runsWithUsage: 1, coverage: 1, totalTokens: 0 });
  });

  it('无分母比率返回 null，时间窗口长度正确', () => {
    expect([rateOrNull(0, 0), rateOrNull(5, 0), rateOrNull(0, -1), rateOrNull(1, 4), rateOrNull(0, 4)]).toEqual([null, null, null, 0.25, 0]);
    const now = new Date('2026-09-27T00:00:00.000Z');
    for (const [win, hours] of [['24h', 24], ['7d', 168], ['30d', 720]] as const) {
      const resolved = resolveStatsWindow(win, now);
      expect(resolved.hours).toBe(hours);
      expect(new Date(resolved.to).getTime() - new Date(resolved.from).getTime()).toBe(hours * 3_600_000);
      expect(resolved.to).toBe(now.toISOString());
    }
  });
});
