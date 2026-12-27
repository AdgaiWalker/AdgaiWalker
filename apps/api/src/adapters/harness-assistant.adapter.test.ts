/**
 * HarnessAssistantAdapter 单测 — 红线全覆盖：
 * AI 可关 / 超时降级并重拉 / 输出拒收降级 / citations fail-closed / 多轮复用 session
 */
import { describe, expect, it } from 'vitest';
import type { AppConfigPort } from '../config/config.port';
import type { AssistantRunnerPort } from '../ports/assistant-runner.port';
import type { SiteContentFullEntry, FsSiteContentIndex } from './fs-site-content-index';
import type { GeminiDirectRunInput, GeminiDirectRunner } from './gemini-direct.runner';
import {
  ASSISTANT_MAX_QUEUE_WAITERS,
  HarnessAssistantAdapter,
  buildFirstTurnPrompt,
  type HarnessRuntimeLike,
} from './harness-assistant.adapter';

const config = (aiEnabled: boolean): AppConfigPort => ({
  getDatabaseUrl: () => undefined,
  isAiEnabled: () => aiEnabled,
});

const ENTRIES: SiteContentFullEntry[] = [
  {
    slug: 'used-macbook-guide',
    title: '我的 MacBook M1 Pro',
    summary: '2800 块闲鱼',
    tags: ['省钱'],
    actionable: true,
    body: '正文：闲鱼购买 MacBook 的完整攻略。',
  },
  {
    slug: 'cc-intro',
    title: 'CC入门',
    summary: 'Claude Code',
    tags: [],
    actionable: false,
    body: '正文：从零驾驭 Claude Code。',
  },
];

const index = {
  async loadCitable() {
    return ENTRIES.map(({ body: _b, ...rest }) => rest);
  },
  async loadCitableFull() {
    return ENTRIES;
  },
  async loadCitableSnapshot() {
    return { buildId: 'test-build', collectionHash: 'b'.repeat(64), entries: ENTRIES };
  },
} as unknown as FsSiteContentIndex;

/** 总是返回规则兜底的假 fallback */
const fallback: AssistantRunnerPort = {
  async ask(input) {
    return {
      answer: '规则兜底回答。',
      citations: [],
      sessionId: input.sessionId ?? 'rule-session',
      aiUsedFlag: false,
      elapsedMs: 0,
    };
  },
};

function makeRuntime(
  behavior: 'ok' | 'slow' | 'bad-output' | 'throw',
): HarnessRuntimeLike & { calls: { prompt: string; sessionId?: string }[] } {
  const calls: { prompt: string; sessionId?: string }[] = [];
  return {
    calls,
    async run(prompt, opts) {
      calls.push({ prompt, sessionId: opts?.sessionId });
      if (behavior === 'slow') {
        await new Promise((r) => setTimeout(r, 300));
        return { sessionId: 'slow-session', finalResponse: '{"answer":"迟到的回答"}' };
      }
      if (behavior === 'throw') throw new Error('TransportClosedError');
      if (behavior === 'bad-output') return { sessionId: 's', finalResponse: '不是 JSON' };
      return {
        sessionId: 'dsh-session-1',
        finalResponse: JSON.stringify({
          answer: 'duola 是艺术生，用 AI 解决真实问题。',
          citations: ['used-macbook-guide', 'draft-post'],
        }),
      };
    },
    async close() {},
  };
}

function adapterFor(runtime: HarnessRuntimeLike, timeoutMs = 80) {
  return new HarnessAssistantAdapter(config(true), index, fallback, () => runtime, timeoutMs);
}

/** 按 text-delta 序列推送通知的假 runtime（模拟流式 JSON 输出） */
function streamingRuntime(chunks: string[]): HarnessRuntimeLike {
  return {
    async run(_prompt, opts) {
      for (const chunk of chunks) {
        opts?.onNotification?.({
          method: 'session.event',
          params: { event: { type: 'assistant/message', data: { stream: [{ type: 'text-chunks', texts: [chunk] }] } } },
        });
      }
      return {
        sessionId: 'dsh-stream-1',
        finalResponse: JSON.stringify({ answer: '完整校验后的回答', citations: [] }),
      };
    },
    async close() {},
  };
}

describe('HarnessAssistantAdapter', () => {
  it('AI 关：不建 runtime，直接兜底', async () => {
    let spawned = 0;
    const a = new HarnessAssistantAdapter(config(false), index, fallback, () => {
      spawned++;
      return makeRuntime('ok');
    });
    const r = await a.ask({ sessionId: null, text: 'duola 是谁', visitorKey: 'v1' });
    expect(spawned).toBe(0);
    expect(r.aiUsedFlag).toBe(false);
    expect(r.answer.length).toBeGreaterThanOrEqual(4);
  });

  it('AI 开：合法输出通过，citations 只留 citable，sessionId 返回真身', async () => {
    const rt = makeRuntime('ok');
    const r = await adapterFor(rt).ask({ sessionId: null, text: 'duola 是谁', visitorKey: 'v1' });
    expect(r.aiUsedFlag).toBe(true);
    expect(r.sessionId).toBe('dsh-session-1');
    expect(r.citations).toEqual([{ slug: 'used-macbook-guide' }]);
    // 首轮 prompt 含整库资料与输出契约
    expect(rt.calls[0]!.prompt).toContain('used-macbook-guide');
    expect(rt.calls[0]!.prompt).toContain('只输出一个 JSON 对象');
  });

  it('多轮：带 sessionId 时只发问题本身并透传 sessionId', async () => {
    const rt = makeRuntime('ok');
    await adapterFor(rt).ask({ sessionId: 'dsh-session-1', text: '他用什么电脑', visitorKey: 'v1' });
    expect(rt.calls[0]!.sessionId).toBe('dsh-session-1');
    expect(rt.calls[0]!.prompt).toBe('他用什么电脑');
  });

  it('超时：第一次保留实例供预热复用；连续第二次才判定僵死并关闭重建', async () => {
    // 冷启动可能比同步预算还贵：一次超时就杀实例会让
    // 「每次都冷启动 → 每次都超时」成死循环（线上小影正是这样坏的）。
    const rt1 = makeRuntime('slow');
    let closed = 0;
    rt1.close = async () => {
      closed++;
    };
    let count = 0;
    const rt2 = makeRuntime('ok');
    const factory = () => (count++ === 0 ? rt1 : rt2);
    const a = new HarnessAssistantAdapter(config(true), index, fallback, factory, 30);

    // 第一问：慢回复超预算 → 降级，但实例**保留**（下一问复用已热的）
    const r1 = await a.ask({ sessionId: null, text: '慢问题', visitorKey: 'v1' });
    expect(r1.aiUsedFlag).toBe(false);
    expect(closed).toBe(0);

    // 第二问复用 rt1（已热）→ 仍超时 → 连续第二次，判定僵死：关闭
    const r2 = await a.ask({ sessionId: null, text: '还是慢', visitorKey: 'v1' });
    expect(r2.aiUsedFlag).toBe(false);
    expect(closed).toBe(1);

    // 第三问用新 runtime，正常出 AI 结果
    const r3 = await a.ask({ sessionId: null, text: '快问题', visitorKey: 'v1' });
    expect(r3.aiUsedFlag).toBe(true);
    expect(count).toBe(2);
  });

  it('输出不合合同 / runtime 异常：降级兜底', async () => {
    const bad = await adapterFor(makeRuntime('bad-output')).ask({
      sessionId: null,
      text: '问题',
      visitorKey: 'v1',
    });
    expect(bad.aiUsedFlag).toBe(false);

    const thrown = await adapterFor(makeRuntime('throw')).ask({
      sessionId: null,
      text: '问题',
      visitorKey: 'v1',
    });
    expect(thrown.aiUsedFlag).toBe(false);
  });

  it('首条 prompt：Walker 站内助手人设 + **全量目录** + 问题（不相关就不夹带正文）', () => {
    const p = buildFirstTurnPrompt(ENTRIES, '你好');
    expect(p).toContain('Walker 站内助手');
    expect(p).not.toContain('小影');
    expect(p).toContain('Dora');
    expect(p).not.toContain('duola');
    expect(p).toContain('第三人称');
    expect(p).toContain('禁止出现 slug');
    // 目录永远完整：每条 slug 都必须在，助手才知道站里有什么
    for (const entry of ENTRIES) expect(p).toContain(entry.slug);
    expect(p).toContain('2800 块闲鱼');
    // 「你好」没有任何指向性，不夹带正文——整库倾泻会把首轮拖到 6–8 秒
    expect(p).not.toContain('闲鱼购买 MacBook 的完整攻略');
    expect(p).toContain('访客问题：你好');
  });

  it('首条 prompt：支持 focusSlug 强制注入当前文章正文（即使问题本身很泛）', () => {
    const p = buildFirstTurnPrompt(ENTRIES, '这篇文章讲了什么？', undefined, { focusSlug: 'used-macbook-guide' });
    expect(p).toContain('闲鱼购买 MacBook 的完整攻略');
    const catalogLine = p.split('\n').find((line) => line.includes('used-macbook-guide')) ?? '';
    expect(catalogLine).toContain('正文见下');
  });

  it('首条 prompt：问题指向某篇时附上该篇正文并在目录里标注', () => {
    const p = buildFirstTurnPrompt(ENTRIES, '闲鱼买的 MacBook 多少钱？');
    expect(p).toContain('闲鱼购买 MacBook 的完整攻略');
    expect(p).toContain('与本次问题相关的正文');
    // 目录里给这条标上「正文见下」，助手才知道哪几条有正文、哪几条只有摘要
    const catalogLine = p.split('\n').find((line) => line.includes('used-macbook-guide')) ?? '';
    expect(catalogLine).toContain('正文见下');
    // 无关条目仍然只在目录里（有摘要，没有正文）
    expect(p).not.toContain('从零驾驭 Claude Code');
  });

  it('流式只外发裁剪后的 answer 文本；原始 JSON 与 citations 不出网关，终值整体覆盖', async () => {
    const rt = streamingRuntime([
      '{"ans',
      'wer":"你好',
      '，这里是答案","citations":["used-macbook-guide"]}',
    ]);
    const seen: string[] = [];
    const r = await adapterFor(rt).askStream(
      { sessionId: null, text: '你好', visitorKey: 'v1' },
      (delta) => seen.push(delta),
    );
    expect(seen.join('')).toBe('你好，这里是答案');
    expect(seen.join('')).not.toContain('citations');
    expect(r.aiUsedFlag).toBe(true);
    expect(r.answer).toBe('完整校验后的回答');
  });

  it('排队时间计入 deadline：锁被占满预算的后来者不开 runtime 直接兜底', async () => {
    let calls = 0;
    const rt: HarnessRuntimeLike = {
      async run() {
        calls += 1;
        // 占锁时长须显著大于 30ms 预算（并发跑测试时定时器会被拖慢，余量留足才不 flaky）
        await new Promise((r) => setTimeout(r, 150));
        return { sessionId: 's', finalResponse: JSON.stringify({ answer: '回答内容足够长', citations: [] }) };
      },
      async close() {},
    };
    const a = adapterFor(rt, 30);
    const first = a.ask({ sessionId: null, text: '第一问', visitorKey: 'v1' });
    const second = a.ask({ sessionId: null, text: '第二问', visitorKey: 'v2' });
    const r2 = await second;
    expect(r2.aiUsedFlag).toBe(false);
    // 排队必然把预算耗尽：第一问占锁时长 ≈ 它自己的预算，而两者用的是同一个预算值，
    // 所以 second 的 (lockedAt - enqueuedAt) 一定落在 budget 边界上——最终是
    // queue-deadline 还是 timeout 由调度抖动决定。这是本场景的固有边界（不是产品缺陷），
    // 两种降级都表示「预算没有被白白花在排队上」，故都接受。
    expect(['queue-deadline', 'timeout']).toContain(r2.degradeReason);
    await first;
    // 第一问调一次；第二问至多再调一次（仅当它恰好抢到锁），绝不重复排队或重试
    expect(calls).toBeLessThanOrEqual(2);
  });

  it('端到端取消：abort 后不等 runtime，弃结果走兜底；实例保留（迟到结果自生自灭）', async () => {
    let closed = 0;
    const rt: HarnessRuntimeLike = {
      async run() {
        return new Promise<{ sessionId: string; finalResponse: unknown }>(() => {});
      },
      async close() {
        closed += 1;
      },
    };
    const a = adapterFor(rt, 5_000);
    const ac = new AbortController();
    const pending = a.askStream(
      { sessionId: null, text: '问题', visitorKey: 'v1', signal: ac.signal },
      () => {},
    );
    setTimeout(() => ac.abort(), 10);
    const r = await pending;
    expect(r.aiUsedFlag).toBe(false);
    // abort 是用户主动行为，不计入实例健康度；实例保留给下一次复用
    expect(closed).toBe(0);
  });
});

describe('观测 P1 采集（token / 首字 / 排队 / 降级原因）', () => {
  it('assistant/message usage 多条求和；首字与排队非空；AI 成功原因 null', async () => {
    const rt: HarnessRuntimeLike = {
      async run(_prompt, opts) {
        const notify = (event: unknown) =>
          opts?.onNotification?.({
            method: 'session.event',
            params: { event },
          });
        notify({
          type: 'assistant/message',
          data: { stream: [{ type: 'text-chunks', texts: ['{"answer":"你'] }] },
        });
        notify({
          type: 'assistant/message',
          data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 60 } },
        });
        notify({
          type: 'assistant/message',
          data: { usage: { inputTokens: 50, outputTokens: 10 } },
        });
        // 缺 usage 的消息：按 0 累加，不抛错
        notify({ type: 'step/end', data: {} });
        notify({
          type: 'assistant/message',
          data: { stream: [{ type: 'text-chunks', texts: ['好"}'] }] },
        });
        return {
          sessionId: 'dsh-obs',
          finalResponse: JSON.stringify({ answer: '你好，这是回答。', citations: [] }),
        };
      },
      async close() {},
    };

    const r = await adapterFor(rt).ask({ sessionId: null, text: '你好', visitorKey: 'v1' });

    expect(r.aiUsedFlag).toBe(true);
    expect(r.usage).toEqual({ inputTokens: 150, outputTokens: 30, cacheReadTokens: 60 });
    expect(r.firstChunkMs).toBeGreaterThanOrEqual(0);
    expect(r.queueWaitMs).toBeGreaterThanOrEqual(0);
    expect(r.degradeReason).toBeNull();
  });

  it('缺 usage 的 AI 回答：token 记 0，不缺字段', async () => {
    const r = await adapterFor(makeRuntime('ok')).ask({
      sessionId: null,
      text: '问题',
      visitorKey: 'v1',
    });
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
  });

  it('降级原因逐路标注：ai-disabled / queue-full / queue-deadline / bad-output / runtime-error / timeout / client-abort', async () => {
    const off = new HarnessAssistantAdapter(
      config(false),
      index,
      fallback,
      () => makeRuntime('ok'),
    );
    expect(
      (await off.ask({ sessionId: null, text: '问题', visitorKey: 'v1' })).degradeReason,
    ).toBe('ai-disabled');

    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => {
      releaseGate = r;
    });
    const full = adapterFor({
      async run() {
        await gate;
        return { sessionId: 's', finalResponse: JSON.stringify({ answer: '通过。', citations: [] }) };
      },
      async close() {},
    });
    const holder = full.ask({ sessionId: null, text: '占锁', visitorKey: 'v0' });
    await new Promise((r) => setTimeout(r, 5));
    const waiters = Array.from({ length: ASSISTANT_MAX_QUEUE_WAITERS }, (_, idx) =>
      full.ask({ sessionId: null, text: `排队-${idx}`, visitorKey: 'v1' }),
    );
    expect(
      (await full.ask({ sessionId: null, text: '溢出', visitorKey: 'v1' })).degradeReason,
    ).toBe('queue-full');
    releaseGate();
    await Promise.all([holder, ...waiters]);

    const queued = adapterFor(
      {
        async run() {
          await new Promise((r) => setTimeout(r, 80));
          return { sessionId: 's', finalResponse: JSON.stringify({ answer: 'ok', citations: [] }) };
        },
        async close() {},
      },
      30,
    );
    const firstSlow = queued.ask({ sessionId: null, text: '占锁-1', visitorKey: 'v1' });
    const secondSlow = queued.ask({ sessionId: null, text: '占锁-2', visitorKey: 'v2' });
    expect(
      (await queued.ask({ sessionId: null, text: '排队太久', visitorKey: 'v3' }))
        .degradeReason,
    ).toBe('queue-deadline');
    await Promise.all([firstSlow, secondSlow]);

    expect(
      (
        await adapterFor(makeRuntime('bad-output')).ask({
          sessionId: null,
          text: '问题',
          visitorKey: 'v1',
        })
      ).degradeReason,
    ).toBe('bad-output');

    expect(
      (
        await adapterFor(makeRuntime('throw')).ask({
          sessionId: null,
          text: '问题',
          visitorKey: 'v1',
        })
      ).degradeReason,
    ).toBe('runtime-error');

    expect(
      (
        await adapterFor(makeRuntime('slow'), 30).ask({
          sessionId: null,
          text: '问题',
          visitorKey: 'v1',
        })
      ).degradeReason,
    ).toBe('timeout');

    const ac = new AbortController();
    ac.abort();
    expect(
      (
        await adapterFor(makeRuntime('ok')).ask({
          sessionId: null,
          text: '问题',
          visitorKey: 'v1',
          signal: ac.signal,
        })
      ).degradeReason,
    ).toBe('client-abort');
  });

  it('超时后保留 runtime 实例：下一问复用已热实例，而不是每次都冷启动', async () => {
    // 冷启动可能比同步预算还贵；超时就杀实例会形成
    // 「每次都冷启动 → 每次都超时」的死循环（小影线上正是这样）。
    const runtime = makeRuntime('slow');
    let created = 0;
    const adapter = new HarnessAssistantAdapter(
      config(true),
      index,
      fallback,
      () => {
        created += 1;
        return runtime;
      },
      80,
    );

    const first = await adapter.ask({ sessionId: null, text: '第一问', visitorKey: 'v1' });
    expect(first.degradeReason).toBe('timeout');

    const second = await adapter.ask({ sessionId: null, text: '第二问', visitorKey: 'v1' });
    expect(second.degradeReason).toBe('timeout');
    // 慢回复两次都超时是预期；关键是实例**没有**被重建
    expect(created).toBe(1);
  });

  it('Gemini 直连激活时跳过 dsh broker，校验 citable 并透传 v1_* 多轮与 usage', async () => {
    let brokerSpawned = 0;
    const seen: GeminiDirectRunInput[] = [];
    const gemini = {
      isActive: () => true,
      async run(input: GeminiDirectRunInput) {
        seen.push(input);
        input.onText?.('{"answer":"Dora 在《我的 MacBook M1 Pro》里写过 2800 块闲鱼购买经验。","citations":["used-macbook-guide","private-draft"]}');
        return {
          output: JSON.stringify({
            answer: 'Dora 在《我的 MacBook M1 Pro》里写过 2800 块闲鱼购买经验。',
            citations: ['used-macbook-guide', 'private-draft'],
          }),
          sessionId: 'v1_gemini_turn_2',
          elapsedMs: 18,
          usage: { inputTokens: 90, outputTokens: 25, cacheReadTokens: 10 },
          firstChunkMs: 6,
          model: 'gemini-3.5-flash-lite',
          fallbackUsed: false,
        };
      },
    } as unknown as GeminiDirectRunner;
    const adapter = new HarnessAssistantAdapter(
      config(true),
      index,
      fallback,
      () => {
        brokerSpawned += 1;
        return makeRuntime('ok');
      },
      80,
      null,
      gemini,
    );
    const deltas: string[] = [];
    const first = await adapter.askStream(
      { sessionId: null, text: 'MacBook 多少钱', visitorKey: 'v1', focusSlug: 'used-macbook-guide' },
      (d) => deltas.push(d),
    );
    expect(brokerSpawned).toBe(0);
    expect(first.aiUsedFlag).toBe(true);
    expect(first.sessionId).toBe('v1_gemini_turn_2');
    expect(first.citations).toEqual([{ slug: 'used-macbook-guide' }]);
    expect(first.usage).toEqual({ inputTokens: 90, outputTokens: 25, cacheReadTokens: 10 });
    expect(deltas.join('')).toContain('2800 块闲鱼购买经验');
    expect(seen[0]!.prompt).toContain('闲鱼购买 MacBook 的完整攻略');

    // v1_* 会话续接时仅传问题本身
    await adapter.ask({ sessionId: 'v1_gemini_turn_2', text: '它有多重？', visitorKey: 'v1' });
    expect(seen[1]!.prompt).toBe('它有多重？');
  });
});
