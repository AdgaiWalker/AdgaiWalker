import { describe, expect, it, vi } from 'vitest';
import type { AppConfigPort } from '../config/config.port';
import type { AssistantRunnerPort } from '../ports/assistant-runner.port';
import type { FsSiteContentIndex, SiteContentFullEntry } from '../adapters/fs-site-content-index';
import { DshAgentRunner } from '../adapters/dsh-agent.runner';
import { HarnessAssistantAdapter } from '../adapters/harness-assistant.adapter';
import { ResidentDshBroker, type HarnessRuntimeLike } from './resident-dsh-broker';

const config: AppConfigPort = {
  getDatabaseUrl: () => undefined,
  isAiEnabled: () => true,
};

const ENTRIES: SiteContentFullEntry[] = [
  {
    slug: 'post-a',
    title: '文章 A',
    summary: '摘要 A',
    tags: [],
    actionable: true,
    body: '正文 A',
  },
];

const index = {
  loadCitableFull: async () => ENTRIES,
} as unknown as FsSiteContentIndex;

const fallback: AssistantRunnerPort = {
  ask: async (input) => ({
    answer: '规则兜底回答。',
    citations: [],
    sessionId: input.sessionId ?? 'rule-session',
    aiUsedFlag: false,
    elapsedMs: 0,
  }),
};

describe('ResidentDshBroker（全站唯一公用常驻 dsh 共享托管）', () => {
  it('DshAgentRunner 与 HarnessAssistantAdapter 共享同一 broker 时仅起一个常驻实例且严格 FIFO 串行', async () => {
    let factoryCalls = 0;
    let inFlight = 0;
    let maxConcurrent = 0;
    const order: string[] = [];
    const closeSpy = vi.fn(async () => {});

    const sharedRuntime: HarnessRuntimeLike = {
      async run(prompt) {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        order.push(`start:${prompt.slice(0, 6)}`);
        await new Promise((r) => setTimeout(r, 20));
        order.push(`end:${prompt.slice(0, 6)}`);
        inFlight -= 1;
        if (prompt.startsWith('NEXT')) {
          return { sessionId: 'dsh-1', finalResponse: JSON.stringify({ ok: 1 }) };
        }
        return {
          sessionId: 'dsh-1',
          finalResponse: JSON.stringify({ answer: '来自共享常驻 dsh 的回答。', citations: ['post-a'] }),
        };
      },
      close: closeSpy,
    };

    const broker = new ResidentDshBroker(() => {
      factoryCalls += 1;
      return sharedRuntime;
    });
    const dshRunner = new DshAgentRunner(config, broker);
    const assistant = new HarnessAssistantAdapter(config, index, fallback, broker, 2_000);

    const [aRes, dRes] = await Promise.all([
      assistant.ask({ sessionId: null, text: '请问文章 A 讲了什么？', visitorKey: 'v1' }),
      dshRunner.run({ prompt: 'NEXT_STEP', cwd: '/tmp', timeoutMs: 2_000 }),
    ]);

    expect(factoryCalls).toBe(1);
    expect(maxConcurrent).toBe(1);
    expect(order).toHaveLength(4);
    expect(order[0]!.startsWith('start:')).toBe(true);
    expect(order[1]!.startsWith('end:')).toBe(true);
    expect(order[2]!.startsWith('start:NEXT_S')).toBe(true);
    expect(order[3]!.startsWith('end:NEXT_S')).toBe(true);
    expect(aRes.aiUsedFlag).toBe(true);
    expect(dRes.output).toEqual({ ok: 1 });

    // 非拥有方 onModuleDestroy 不应提前关停共享 broker；broker 自己销毁才关闭
    await dshRunner.onModuleDestroy();
    await assistant.onModuleDestroy();
    expect(closeSpy).toHaveBeenCalledTimes(0);

    await broker.onModuleDestroy();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('共享队列上超过 ASSISTANT_MAX_QUEUE_WAITERS 时，后来 /assistant 请求按 queue-full 优雅降级', async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const broker = new ResidentDshBroker(() => ({
      async run(prompt) {
        if (prompt === 'HOLD') await gate;
        return {
          sessionId: 's',
          finalResponse: JSON.stringify({ answer: 'ok', citations: [] }),
        };
      },
      async close() {},
    }));
    const dshRunner = new DshAgentRunner(config, broker);
    const assistant = new HarnessAssistantAdapter(config, index, fallback, broker, 2_000);

    const holding = dshRunner.run({ prompt: 'HOLD', cwd: '/tmp', timeoutMs: 5_000 });
    await new Promise((r) => setTimeout(r, 10));

    // 队列上限为 3，连续发 4 个 /assistant 请求，第 4 个应立刻 queue-full 降级
    const p1 = assistant.ask({ sessionId: 's', text: 'q1', visitorKey: 'v1' });
    const p2 = assistant.ask({ sessionId: 's', text: 'q2', visitorKey: 'v2' });
    const p3 = assistant.ask({ sessionId: 's', text: 'q3', visitorKey: 'v3' });
    const p4 = await assistant.ask({ sessionId: 's', text: 'q4', visitorKey: 'v4' });

    expect(p4.aiUsedFlag).toBe(false);
    expect(p4.degradeReason).toBe('queue-full');

    releaseFirst();
    await Promise.all([holding, p1, p2, p3]);
  });

  it('drop() 后关闭旧实例，下次请求自动懒重建', async () => {
    let factoryCalls = 0;
    const closed = vi.fn(async () => {});
    const broker = new ResidentDshBroker(() => {
      factoryCalls += 1;
      return {
        async run() {
          return { sessionId: `s-${factoryCalls}`, finalResponse: '{"ok":1}' };
        },
        close: closed,
      };
    });
    const dshRunner = new DshAgentRunner(config, broker);

    const first = await dshRunner.run({ prompt: 'p1', cwd: '/tmp', timeoutMs: 2_000 });
    expect(first.sessionId).toBe('s-1');
    await broker.drop();
    expect(closed).toHaveBeenCalledTimes(1);

    const second = await dshRunner.run({ prompt: 'p2', cwd: '/tmp', timeoutMs: 2_000 });
    expect(second.sessionId).toBe('s-2');
    expect(factoryCalls).toBe(2);
  });
});
