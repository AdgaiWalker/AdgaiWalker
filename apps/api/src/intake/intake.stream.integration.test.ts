import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { AppModule } from '../app.module';
import { APP_CONFIG } from '../config/config.port';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { DshAgentRunner, type AgentRunInput } from '../adapters/dsh-agent.runner';
import { GeminiDirectRunner } from '../adapters/gemini-direct.runner';
import { FsSiteContentIndex } from '../adapters/fs-site-content-index';

describe('POST /intake/stream SSE telemetry & client-abort integration', () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: PrismaClient;
  let aiEnabled = false;
  let runnerHandler: (input: AgentRunInput) => Promise<{ output: unknown; elapsedMs: number; sessionId?: string }> =
    async () => ({ output: { bucketId: 'default', nextStep: '默认建议。' }, elapsedMs: 1 });

  const testCookies = [
    '1'.repeat(64),
    '2'.repeat(64),
    '3'.repeat(64),
  ];
  const createdFeatureEventIds: string[] = [];

  beforeAll(async () => {
    vi.stubEnv('WALKER_ADMIN_TOKEN', 'intake-stream-test-token');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({
        getDatabaseUrl: () => process.env.DATABASE_URL ?? '',
        isAiEnabled: () => aiEnabled,
      })
      .overrideProvider(GeminiDirectRunner)
      .useValue({
        isActive: () => false,
        resolveTarget: () => null,
      })
      .overrideProvider(DshAgentRunner)
      .useValue({
        run: (input: AgentRunInput) => runnerHandler(input),
      })
      .overrideProvider(FsSiteContentIndex)
      .useValue({
        loadCitable: async () => [{ slug: 'post-a', title: '文章 A', summary: '摘要', tags: [], actionable: false }],
        loadCitableFull: async () => [
          { slug: 'post-a', title: '文章 A', summary: '摘要', tags: [], actionable: false, body: '公开正文。' },
        ],
        loadCitableSnapshot: async () => ({
          buildId: 'test',
          collectionHash: 'a'.repeat(64),
          entries: [{ slug: 'post-a', title: '文章 A', summary: '摘要', tags: [], actionable: false, body: '公开正文。' }],
        }),
      })
      .compile();

    app = module.createNestApplication({ logger: false });
    db = module.get<PrismaAdapter>(PrismaAdapter).getClient()!;
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  }, 30_000);

  afterAll(async () => {
    if (db) {
      if (createdFeatureEventIds.length > 0) {
        await db.conversationLogResource.deleteMany({
          where: { resourceType: 'event', resourceKey: { in: createdFeatureEventIds } },
        });
        await db.featureEvent.deleteMany({
          where: { id: { in: createdFeatureEventIds } },
        });
      }
      await db.clue.deleteMany({ where: { anonId: { in: testCookies } } });
      await db.guestQuota.deleteMany({ where: { anonId: { in: testCookies } } });
    }
    await app?.close();
    vi.unstubAllEnvs();
  });

  async function findMatchIntakeEventsByRequestId(clientRequestId: string) {
    const rows = await db.featureEvent.findMany({
      where: { featureKey: 'match.intake' },
      orderBy: { at: 'asc' },
    });
    const matched = rows.filter((row) => {
      const props = row.props as Record<string, unknown> | null;
      return props?.clientRequestId === clientRequestId;
    });
    for (const row of matched) {
      if (!createdFeatureEventIds.includes(row.id)) {
        createdFeatureEventIds.push(row.id);
      }
    }
    return matched;
  }

  it('AI_ENABLED=false 时流式接口正常完成并记录完整 match.intake 遥测', async () => {
    aiEnabled = false;
    const visitId = 'visit_intake_rule_01';
    const clientRequestId = 'req_intake_rule_01';

    const response = await fetch(`${baseUrl}/intake/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `walker-anon=${testCookies[0]}`,
      },
      body: JSON.stringify({
        body: '我想学 AI 但不知道从哪里开始搭工作流',
        visitId,
        clientRequestId,
      }),
    });

    expect(response.status).toBe(200);
    const sseBody = await response.text();
    const frames = sseBody
      .trim()
      .split('\n\n')
      .map((frame) => {
        const type = frame.split('\n').find((l) => l.startsWith('event: '))?.slice(7);
        const dataLine = frame.split('\n').find((l) => l.startsWith('data: '))?.slice(6);
        return { type, data: dataLine ? (JSON.parse(dataLine) as Record<string, unknown>) : null };
      });

    expect(frames.some((f) => f.type === 'done')).toBe(true);
    const doneFrame = frames.find((f) => f.type === 'done')!.data as {
      result: { clueId: string; nextStep: string; aiUsedFlag: boolean; degradeReason: string | null };
    };
    expect(doneFrame.result.aiUsedFlag).toBe(false);
    expect(doneFrame.result.degradeReason).toBe('ai-disabled');
    expect(doneFrame.result.nextStep.length).toBeGreaterThan(4);

    await vi.waitFor(async () => {
      const events = await findMatchIntakeEventsByRequestId(clientRequestId);
      expect(events.map((e) => e.event)).toEqual(['attempt', 'success']);
      const success = events[1]!;
      expect(success.props).toMatchObject({
        clueId: doneFrame.result.clueId,
        visitId,
        clientRequestId,
        aiUsedFlag: false,
        degradeReason: 'ai-disabled',
        model: 'rule',
        tokensIn: 0,
        tokensOut: 0,
        answer: doneFrame.result.nextStep,
        interrupted: false,
      });
      const serialized = JSON.stringify(success.props);
      expect(serialized).not.toMatch(/dropoff|blindspot|friction|good_exit/);
    });
  });

  it('AI_ENABLED=true 正常流式返回（Node 22 下不会在读完 POST body 后误触发 close 中止）', async () => {
    aiEnabled = true;
    const visitId = 'visit_intake_ai_ok_02';
    const clientRequestId = 'req_intake_ai_ok_02';

    runnerHandler = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 35));
      expect(input.signal?.aborted).toBe(false);
      input.onText?.('{"bucketId":"coding","nextStep":"先跑通一个');
      input.onText?.('最小闭环。","citations":["post-a"],"quickReplies":["继续"]}');
      return {
        output: {
          bucketId: 'coding',
          nextStep: '先跑通一个最小闭环。',
          citations: ['post-a'],
          quickReplies: ['继续'],
        },
        elapsedMs: 40,
      };
    };

    const response = await fetch(`${baseUrl}/intake/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `walker-anon=${testCookies[1]}`,
      },
      body: JSON.stringify({
        body: '帮我把工作流拆成一个最小可运行闭环',
        visitId,
        clientRequestId,
      }),
    });

    expect(response.status).toBe(200);
    const sseBody = await response.text();
    expect(sseBody).toContain('event: delta');
    expect(sseBody).toContain('event: done');

    await vi.waitFor(async () => {
      const events = await findMatchIntakeEventsByRequestId(clientRequestId);
      expect(events.map((e) => e.event)).toEqual(['attempt', 'success']);
      const success = events[1]!;
      expect(success.props).toMatchObject({
        visitId,
        clientRequestId,
        bucketId: 'coding',
        aiUsedFlag: true,
        degradeReason: null,
        answer: '先跑通一个最小闭环。',
        citations: [{ slug: 'post-a', title: '文章 A' }],
        interrupted: false,
      });
      expect(typeof (success.props as Record<string, unknown>).firstChunkMs).toBe('number');
    });
  });

  it('POST /intake/stream 客户端中途 abort 时释放配额并记录 client-abort（无规则兜底文本）', async () => {
    aiEnabled = true;
    const visitId = 'visit_intake_abort_03';
    const clientRequestId = 'req_intake_abort_03';

    let runnerStarted!: () => void;
    const runnerStartedPromise = new Promise<void>((resolve) => {
      runnerStarted = resolve;
    });

    runnerHandler = async (input) => {
      runnerStarted();
      await new Promise<void>((_resolve, reject) => {
        if (input.signal?.aborted) {
          reject(new Error('runner-aborted'));
          return;
        }
        const timer = setTimeout(() => reject(new Error('runner-timeout')), 5_000);
        input.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new Error('runner-aborted'));
          },
          { once: true },
        );
      });
      throw new Error('unreachable');
    };

    const abortController = new AbortController();
    const fetchPromise = fetch(`${baseUrl}/intake/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `walker-anon=${testCookies[2]}`,
      },
      body: JSON.stringify({
        body: '我想排查工具台流式请求为什么迟迟没有响应',
        visitId,
        clientRequestId,
      }),
      signal: abortController.signal,
    });

    // 等 HTTP 响应头到达后再中止，模拟真实 SSE 客户端中途点停止/切走页面
    const response = await fetchPromise;
    expect(response.status).toBe(200);
    await runnerStartedPromise;
    await new Promise((resolve) => setTimeout(resolve, 25));
    abortController.abort();
    await response.body?.cancel().catch(() => {});

    await vi.waitFor(async () => {
      const events = await findMatchIntakeEventsByRequestId(clientRequestId);
      expect(events.map((e) => e.event)).toEqual(['attempt', 'fail']);
      const fail = events[1]!;
      expect(fail.failCode).toBe('client-abort');
      expect(fail.props).toMatchObject({
        visitId,
        clientRequestId,
        interrupted: true,
        degradeReason: 'client-abort',
        aiUsedFlag: false,
        answer: null,
      });
      expect(typeof (fail.props as Record<string, unknown>).waitMs).toBe('number');
    });

    // 配额已释放，未留下未补偿扣减或孤儿 Clue
    const quota = await db.guestQuota.findUnique({ where: { anonId: testCookies[2] } });
    expect(quota?.usedCount ?? 0).toBe(0);
    const clueCount = await db.clue.count({ where: { anonId: testCookies[2] } });
    expect(clueCount).toBe(0);
  });

  it('Turnstile 开启且缺少 token 时在开启 SSE 前直接返回 HTTP 403 JSON（非 HTTP 200）', async () => {
    const prevSecret = process.env.TURNSTILE_SECRET;
    const prevHosts = process.env.TURNSTILE_HOSTNAMES;
    process.env.TURNSTILE_SECRET = 'test-secret-for-stream-precheck';
    process.env.TURNSTILE_HOSTNAMES = 'www.iwalk.pro';
    try {
      const response = await fetch(`${baseUrl}/intake/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: '测试未通过人机验证时的真实 HTTP 状态码' }),
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('content-type')).toContain('application/json');
      const payload = (await response.json()) as { code?: string; message?: string };
      expect(payload.code).toBe('turnstile-failed');
      expect(typeof payload.message).toBe('string');
    } finally {
      if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET;
      else process.env.TURNSTILE_SECRET = prevSecret;
      if (prevHosts === undefined) delete process.env.TURNSTILE_HOSTNAMES;
      else process.env.TURNSTILE_HOSTNAMES = prevHosts;
    }
  });
});
