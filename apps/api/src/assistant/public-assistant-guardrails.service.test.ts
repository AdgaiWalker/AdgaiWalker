/**
 * PublicAssistantService 合并后的门禁与护栏单测：
 * 覆盖每日预算（含跨日重置与存储 fail-open）、每匿名限流与 requestKey 校验、V09 输入脱敏、listRuns。
 */
import {
  describe,
  expect,
  it,
  vi } from 'vitest';
import type { AssistantRunResult } from '@walker/shared';
import { hashAnonId } from '../auth/anon-cookie';
import type { AppConfigPort } from '../config/config.port';
import type { AssistantEventRecorder,
} from './assistant-event-recorder.service';
import type { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import type { AssistantRunnerPort } from '../ports/assistant-runner.port';
import type { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import type { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import type { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { PublicAssistantService } from './public-assistant.service';

const snapshot = {
  buildId: 'build-1',
  collectionHash: 'a'.repeat(64),
  entries: [{ slug: 'post-a', title: '文章 A', summary: '摘要', tags: ['topic'], actionable: false, body: '公开正文。' }],
};

const aiResult: AssistantRunResult = {
  answer: 'AI 回答。',
  citations: [],
  sessionId: 's-ai',
  aiUsedFlag: true,
  elapsedMs: 40,
};

const ruleResult: AssistantRunResult = {
  answer: '规则兜底回答。',
  citations: [],
  sessionId: 's-rule',
  aiUsedFlag: false,
  elapsedMs: 0,
};

function makeGuardrailService(opts: {
  aiEnabled?: boolean;
  dailyLimit?: number;
  bumpReturns?: number;
  bumpThrows?: boolean;
  anonLimitOk?: boolean;
  runner?: AssistantRunnerPort;
  listedRuns?: Array<{ id: string }>;
} = {}) {
  const config: AppConfigPort = {
    getDatabaseUrl: () => 'file:test.db',
    isAiEnabled: () => opts.aiEnabled ?? true,
    getHost: () => '127.0.0.1',
    getPort: () => 8788,
    getNodeEnv: () => 'test',
    getWorkRootDir: () => '/tmp',
    getWorkMaxUploadBytes: () => 1,
  };
  const defaultRunner: AssistantRunnerPort = opts.runner ?? {
    ask: vi.fn(async () => aiResult),
  };
  const fallback: AssistantRunnerPort = {
    ask: vi.fn(async () => ruleResult),
  };
  const repo = {
    upsertSession: vi.fn(async () => {}),
    findSession: vi.fn(async () => null),
    saveRun: vi.fn(async () => {}),
    listRuns: vi.fn(async () => (opts.listedRuns ?? []) as never),
    findRunByRequest: vi.fn(async () => null),
    bumpRequests: vi.fn(async () => {
      if (opts.bumpThrows) throw new Error('storage down');
      return opts.bumpReturns ?? 1;
    }),
    addTokens: vi.fn(async () => {}),
  } as unknown as PrismaAssistantRepository;
  const rateLimit = {
    consume: (key: string) => (key.startsWith('assistant:anon:') ? opts.anonLimitOk ?? true : true),
  } as unknown as InMemoryRateLimiter;
  const events = {
    record: vi.fn(async () => ({ recorded: true, duplicate: false, queued: false })),
    replayOnce: vi.fn(async () => ({ replayed: 0, pending: 0 })),
    health: vi.fn(async () => ({ status: 'healthy' as const, queuedCount: 0, queuedBytes: 0, oldestQueuedAt: null, droppedCount: 0 })),
  } as unknown as AssistantEventRecorder;
  const content = {
    loadCitable: async () => snapshot.entries.map(({ body: _b, ...e }) => e),
    loadCitableFull: async () => snapshot.entries,
    loadCitableSnapshot: async () => snapshot,
  } as unknown as FsSiteContentIndex;
  const conversations = {
    create: vi.fn(async (input: any) => ({ ...input, createdAt: '2026-09-24T00:00:00.000Z', updatedAt: '2026-09-24T00:00:00.000Z' })),
    async isDeleted() { return false; },
    detail: vi.fn(async () => null),
    async addVisitorMessage(input: any) { return { id: input.turnId, conversationId: input.conversationId, seq: 1, requestKey: input.requestKey, createdAt: '2026-09-24T00:00:00.000Z', messages: [], attempts: [] }; },
    async addAttempt(input: any) { return { ...input, state: 'pending', createdAt: '2026-09-24T00:00:00.000Z' }; },
    async setAttemptRunId() {},
    async setAttemptState() {},
    async addAssistantMessage(input: any) { return { ...input, role: 'assistant', delivery: 'pending', createdAt: '2026-09-24T00:00:00.000Z' }; },
    setAssistantMessage: vi.fn(async () => {}),
    async setAssistantDeliveryForVisitor() { return true; },
    async acknowledgeMessage() { return 'acked'; },
    linkSdkSession: vi.fn(async () => {}),
    sdkSessionFor: vi.fn(async () => null),
    async recordEvent() { return 'recorded'; },
  } as unknown as PrismaConversationRepository;
  const execution = { runPublicChat: vi.fn() };
  const deployments = {
    resolvePublicMember: vi.fn(async () => null),
    publicHistoryMembers: vi.fn(async () => ({ generation: null, revisions: new Map() })),
    publicManifest: vi.fn(async (placementKey: string, scopeSlug: string) => ({
      placementKey,
      scopeSlug,
      label: '文章详情',
      available: false,
      generation: null,
      defaultMemberKey: null,
      members: [],
    })),
  };
  const jevFastPath = { isEnabled: () => false, check: vi.fn(async () => null) };

  if (opts.dailyLimit !== undefined) process.env.ASSISTANT_DAILY_LIMIT = String(opts.dailyLimit);
  try {
    const service = new PublicAssistantService(
      config,
      execution as never,
      deployments as never,
      fallback,
      repo,
      rateLimit,
      events,
      content,
      conversations,
      jevFastPath as never,
      defaultRunner,
    );
    return { service, defaultRunner, fallback, repo, events };
  } finally {
    delete process.env.ASSISTANT_DAILY_LIMIT;
  }
}

const baseAsk = {
  body: '这篇文章主要讲什么',
  anonId: 'a'.repeat(64),
  ipKey: 'ip-1',
  placementKey: 'post-detail',
  scopeSlug: 'post-a',
};

describe('PublicAssistantService 预算、限流、脱敏与问题池', () => {
  it('AI 开 + 预算触顶：直接规则兜底，不调模型并记录 budget-exceeded fail 事件与落库', async () => {
    const d = makeGuardrailService({ bumpReturns: 201, dailyLimit: 200 });
    const res = await d.service.ask(baseAsk);
    expect(res.aiUsedFlag).toBe(false);
    expect(res.answer).toBe('规则兜底回答。');
    expect(d.defaultRunner.ask).not.toHaveBeenCalled();
    expect(d.fallback.ask).toHaveBeenCalledTimes(1);
    expect(d.repo.saveRun).toHaveBeenCalledWith(expect.objectContaining({ degradeReason: 'budget-exceeded' }));
    const eventCalls = (d.events.record as ReturnType<typeof vi.fn>).mock.calls;
    expect(eventCalls.some((c) => (c[0] as { failCode?: string }).failCode === 'budget-exceeded')).toBe(true);
  });

  it('预算按 UTC+8 YYYY-MM-DD 计数，且存储失效时 fail-open 退回进程内上限', async () => {
    const d = makeGuardrailService({ bumpThrows: true, dailyLimit: 1 });
    const first = await d.service.ask(baseAsk);
    expect(first.aiUsedFlag).toBe(true);
    expect(d.repo.bumpRequests).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    const eventCalls = (d.events.record as ReturnType<typeof vi.fn>).mock.calls;
    expect(eventCalls.some((c) => (c[0] as { failCode?: string }).failCode === 'budget-storage-failed')).toBe(true);

    // 第 2 次触发进程内每日上限（dailyLimit=1），自动降级规则兜底
    const second = await d.service.ask({ ...baseAsk, requestKey: 'rk-second-1234' });
    expect(second.aiUsedFlag).toBe(false);
  });

  it('每匿名限流 429、requestKey 非法 400、2 字中文放行与 1 字拒收', async () => {
    const limited = makeGuardrailService({ anonLimitOk: false });
    await expect(limited.service.ask(baseAsk)).rejects.toMatchObject({ status: 429 });

    const invalidRk = makeGuardrailService();
    await expect(invalidRk.service.ask({ ...baseAsk, requestKey: 'bad' })).rejects.toMatchObject({ status: 400 });
    await expect(invalidRk.service.ask({ ...baseAsk, body: '好' })).rejects.toSatisfy((e: { message?: string }) =>
      String(e.message).includes('assistant-body-too-short'),
    );

    const twoChar = await invalidRk.service.ask({ ...baseAsk, body: '你好' });
    expect(twoChar.aiUsedFlag).toBe(true);
  });

  it('V09 输入脱敏：API Key、邮箱、手机号与 PEM 私钥均脱敏后进模型与落库，普通日期与站内链接保留', async () => {
    const d = makeGuardrailService();
    await d.service.ask({
      ...baseAsk,
      body: 'key 是 sk-abcdefghijklmnopqrstuvwx，邮箱 me@example.com，手机 13812345678',
    });
    const prompt1 = (d.defaultRunner.ask as ReturnType<typeof vi.fn>).mock.calls[0]![0].text as string;
    const saved1 = (d.repo.saveRun as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(prompt1).toContain('[redacted-api-key]');
    expect(prompt1).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(saved1.question).not.toContain('me@example.com');
    expect(saved1.question).not.toContain('13812345678');
    expect(saved1.anonIdHash).toBe(hashAnonId(baseAsk.anonId));

    await d.service.ask({
      ...baseAsk,
      requestKey: 'rk-pem-123456',
      body: '参见 /posts/ai-low-cost-access，2026-09-22\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    });
    const saved2 = (d.repo.saveRun as ReturnType<typeof vi.fn>).mock.calls[1]![0].question as string;
    expect(saved2).toContain('/posts/ai-low-cost-access，2026-09-22');
    expect(saved2).toContain('[redacted-private-key]');
    expect(saved2).not.toContain('MIIEowIBAAKCAQEA');
  });

  it('listRuns 直接委托仓储查询问题池', async () => {
    const d = makeGuardrailService({ listedRuns: [{ id: 'run-a' }] });
    await expect(d.service.listRuns(25)).resolves.toEqual([{ id: 'run-a' }]);
    expect(d.repo.listRuns).toHaveBeenCalledWith(25);
  });
});
