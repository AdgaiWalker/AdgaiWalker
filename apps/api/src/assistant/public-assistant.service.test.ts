import { describe, expect, it, vi } from 'vitest';
import type { AppConfigPort } from '../config/config.port';
import type { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import type { AssistantRunnerPort } from '../ports/assistant-runner.port';
import type { AssistantEventRecorder } from './assistant-event-recorder.service';
import type { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import type { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import type { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { hashAnonId } from '../auth/anon-cookie';
import { PublicAssistantService } from './public-assistant.service';
import { assistantStreamEventId } from '@walker/shared/assistant';

const anonId = 'visitor-cookie-token';
const snapshot = {
  buildId: 'build-1',
  collectionHash: 'a'.repeat(64),
  entries: [{ slug: 'post-a', title: '文章 A', summary: '摘要', tags: ['topic'], actionable: false, body: '核验后的公开正文。' }],
};

function makeService(options: {
  aiEnabled?: boolean;
  snapshotFailure?: boolean;
  sdkSession?: string | null;
  historyDetail?: unknown;
  hangSessionSave?: boolean;
  conversationDeleted?: boolean;
  jevFastPath?: any;
  defaultRunner?: AssistantRunnerPort | null;
} = {}) {
  const config: AppConfigPort = {
    getDatabaseUrl: () => 'file:test.db',
    isAiEnabled: () => options.aiEnabled ?? true,
  };
  const defaultRunner: AssistantRunnerPort | undefined = options.defaultRunner === null
    ? undefined
    : options.defaultRunner ?? {
        ask: vi.fn(async () => ({
          answer: '模型给出的具体回答。',
          citations: [{ slug: 'post-a' }],
          sessionId: 'sdk-session-1',
          aiUsedFlag: true,
          elapsedMs: 120,
        })),
        askStream: vi.fn(async (_input, onText) => {
          onText('模型给出的具体回答。');
          return {
            answer: '模型给出的具体回答。',
            citations: [{ slug: 'post-a' }, { slug: 'private-post' }],
            sessionId: 'sdk-session-1',
            aiUsedFlag: true,
            elapsedMs: 120,
          };
        }),
      };
  const fallback: AssistantRunnerPort = {
    ask: vi.fn(async (input) => ({
      answer: '规则模式回答。',
      citations: [],
      sessionId: input.sessionId ?? 'rule-session',
      aiUsedFlag: false,
      elapsedMs: 0,
    })),
  };
  const repo = {
    upsertSession: vi.fn(async () => {
      if (options.hangSessionSave) await new Promise<void>(() => {});
    }),
    findSession: vi.fn(async () => null),
    saveRun: vi.fn(async () => {}),
    findRunByRequest: vi.fn(async () => null),
    bumpRequests: vi.fn(async () => 1),
    addTokens: vi.fn(async () => {}),
  } as unknown as PrismaAssistantRepository;
  const rateLimit = { consume: () => true } as unknown as InMemoryRateLimiter;
  const events = {
    record: vi.fn(async () => ({ recorded: true, duplicate: false, queued: false })),
    replayOnce: vi.fn(async () => ({ replayed: 0, pending: 0 })),
    health: vi.fn(async () => ({ status: 'healthy' as const, queuedCount: 0, queuedBytes: 0, oldestQueuedAt: null, droppedCount: 0 })),
  } as unknown as AssistantEventRecorder;
  const content = {
    loadCitable: async () => snapshot.entries.map(({ body: _body, ...entry }) => entry),
    loadCitableFull: async () => snapshot.entries,
    loadCitableSnapshot: async () => {
      if (options.snapshotFailure) throw new Error('snapshot-unavailable');
      return snapshot;
    },
  } as unknown as FsSiteContentIndex;
  const conversations = {
    create: vi.fn(async (input: any) => ({ ...input, createdAt: '2026-09-24T00:00:00.000Z', updatedAt: '2026-09-24T00:00:00.000Z' })),
    async isDeleted() { return options.conversationDeleted ?? false; },
    detail: vi.fn(async () => options.historyDetail as never ?? null),
    async addVisitorMessage(input: any) { return { id: input.turnId, conversationId: input.conversationId, seq: 1, requestKey: input.requestKey, createdAt: '2026-09-24T00:00:00.000Z', messages: [], attempts: [] }; },
    async addAttempt(input: any) { return { ...input, state: 'pending', createdAt: '2026-09-24T00:00:00.000Z' }; },
    setAttemptState: vi.fn(async () => {}),
    async addAssistantMessage(input: any) { return { ...input, role: 'assistant', delivery: 'pending', createdAt: '2026-09-24T00:00:00.000Z' }; },
    setAssistantMessage: vi.fn(async () => {}),
    async setAssistantDeliveryForVisitor() { return true; },
    async acknowledgeMessage() { return 'acked'; },
    linkSdkSession: vi.fn(async () => {}),
    sdkSessionFor: vi.fn(async () => options.sdkSession ?? null),
    async recordEvent() { return 'recorded'; },
  } as unknown as PrismaConversationRepository;
  const defaultJevFastPath = options.jevFastPath ?? {
    isEnabled: () => false,
    check: vi.fn(async () => null),
  };
  const service = new PublicAssistantService(
    config,
    fallback,
    repo,
    rateLimit,
    events,
    content,
    conversations,
    defaultJevFastPath as never,
    defaultRunner,
  );
  return { service, defaultRunner, fallback, repo, conversations, events };
}

describe('PublicAssistantService', () => {
  it('持久幂等重放保持 accepted → delta → done 的序号和空 runId', async () => {
    const h = makeService();
    vi.mocked(h.repo.findRunByRequest).mockResolvedValue({
      id: 'prior-run', sessionId: 'prior-session', question: '之前的问题', answer: '之前的回答',
      citations: ['post-a'], aiUsedFlag: true, elapsedMs: 12, source: 'assistant-stream', createdAt: '2026-09-28T00:00:00.000Z',
    });
    const frames: Array<{ type: string; sequence: number; eventId: string; runId: string | null }> = [];
    const record = (event: { type: string; sequence: number; eventId: string; runId: string | null }) => {
      frames.push({ type: event.type, sequence: event.sequence, eventId: event.eventId, runId: event.runId });
    };
    const result = await h.service.askStream({
      body: '之前的问题', anonId, ipKey: 'ip-hash', requestKey: 'repeat-key-0001',
      placementKey: 'post-detail', scopeSlug: 'post-a',
    }, {
      accepted: record,
      delta: record,
      done: record,
      error: () => {},
    });
    expect(frames).toEqual([0, 1, 2].map((sequence, index) => ({
      type: ['accepted', 'delta', 'done'][index], sequence,
      eventId: assistantStreamEventId(result.messageId, sequence), runId: null,
    })));
    expect(h.defaultRunner!.askStream).not.toHaveBeenCalled();
  });

  it('并发同键请求复用运行并向第二观察者重放完整帧', async () => {
    const h = makeService();
    const input = {
      body: '同一个问题', anonId, ipKey: 'ip-hash', requestKey: 'repeat-key-0002',
      placementKey: 'post-detail', scopeSlug: 'post-a',
    };
    const first: string[] = [];
    const replayed: Array<{ type: string; sequence: number; runId: string | null }> = [];
    const sink = {
      accepted: (event: { type: string }) => first.push(event.type),
      delta: (event: { type: string }) => first.push(event.type),
      done: (event: { type: string }) => first.push(event.type),
      error: () => {},
    };
    const second = {
      accepted: (event: { type: string; sequence: number; runId: string | null }) => replayed.push(event),
      delta: (event: { type: string; sequence: number; runId: string | null }) => replayed.push(event),
      done: (event: { type: string; sequence: number; runId: string | null }) => replayed.push(event),
      error: () => {},
    };
    const [answer, duplicate] = await Promise.all([
      h.service.askStream(input, sink), h.service.askStream(input, second),
    ]);
    expect(duplicate).toEqual(answer);
    expect(h.defaultRunner!.askStream).toHaveBeenCalledTimes(1);
    expect(first).toEqual(['accepted', 'delta', 'done']);
    expect(replayed.map(({ type, sequence, runId }) => ({ type, sequence, runId }))).toEqual([
      { type: 'accepted', sequence: 0, runId: null },
      { type: 'delta', sequence: 1, runId: null },
      { type: 'done', sequence: 2, runId: null },
    ]);
  });

  it('已下线位置 home-xiaoying 请求直接降级到规则回答，不调用模型', async () => {
    const h = makeService();
    const result = await h.service.ask({
      body: '这篇文章讲了什么具体方法？', anonId, ipKey: 'ip-hash', requestKey: 'home-xiaoying-retired-1',
      placementKey: 'home-xiaoying', scopeSlug: 'site-public',
    });
    expect(result.aiUsedFlag).toBe(false);
    expect(h.defaultRunner!.askStream).not.toHaveBeenCalled();
    expect(h.repo.saveRun).toHaveBeenCalledWith(expect.objectContaining({ degradeReason: 'deployment-disabled' }));
  });

  it('does not recreate, answer, or restore a conversation after its deletion tombstone', async () => {
    const h = makeService({ conversationDeleted: true });
    await expect(h.service.ask({
      body: '用文章里的方法怎么开始？', anonId, ipKey: 'ip-hash', requestKey: 'public-after-delete',
      placementKey: 'post-detail', scopeSlug: 'post-a',
    })).rejects.toMatchObject({ status: 410 });
    expect(await h.service.conversationHistory(anonId, 'post-detail', 'post-a')).toMatchObject({ conversationId: null, messages: [] });
    expect(h.conversations.create).not.toHaveBeenCalled();
    expect(h.defaultRunner!.askStream).not.toHaveBeenCalled();
  });

  it('keeps validated position events on the spool path when database persistence is unavailable', async () => {
    const h = makeService();
    vi.mocked(h.events.record).mockResolvedValue({ recorded: false, duplicate: false, queued: true });
    vi.mocked(h.conversations.detail).mockRejectedValue(new Error('database unavailable'));

    const result = await h.service.recordInteraction(anonId, 'ip-hash', {
      schemaVersion: 1, eventId: 'v16-queued-open-0001', event: 'open',
      placementKey: 'post-detail', scopeSlug: 'post-a', occurredAt: '2026-09-25T00:00:00.000Z',
    });

    expect(result).toEqual({ recorded: false, duplicate: false });
    expect(h.events.record).toHaveBeenCalledWith(expect.objectContaining({
      eventId: 'v16-queued-open-0001', featureKey: 'assistant.interaction', event: 'open',
      actorType: 'visitor', conversationId: null,
      props: expect.objectContaining({ placementKey: 'post-detail', scopeSlug: 'post-a' }),
    }));
  });

  it('returns a generated answer when final persistence does not settle', async () => {
    const h = makeService({ hangSessionSave: true });
    const outcome = await Promise.race([
      h.service.ask({
        body: '用文章里的方法怎么开始？', anonId, ipKey: 'ip-hash', requestKey: 'public-key-timeout',
        placementKey: 'post-detail', scopeSlug: 'post-a',
      }),
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 1_000)),
    ]);

    expect(outcome).not.toBe('timed-out');
    expect(outcome).toMatchObject({ answer: '模型给出的具体回答。', aiUsedFlag: true });
  });

  it('keeps an old request without placement on the rule path', async () => {
    const h = makeService();
    const result = await h.service.ask({ body: '请帮我看看', anonId, ipKey: 'ip-hash' });
    expect(result.aiUsedFlag).toBe(false);
    expect(h.defaultRunner!.askStream).not.toHaveBeenCalled();
    expect(h.repo.saveRun).toHaveBeenCalledWith(expect.objectContaining({ degradeReason: 'deployment-disabled' }));
  });

  it('does not start the model when AI is disabled or the verified snapshot is unavailable', async () => {
    const disabled = makeService({ aiEnabled: false });
    const events: string[] = [];
    await disabled.service.askStream({ body: '一个问题', anonId, ipKey: 'ip-hash', placementKey: 'post-detail', scopeSlug: 'post-a' }, {
      accepted: () => events.push('accepted'),
      delta: (event) => { events.push('delta'); expect(event.delta).toBe('规则模式回答。'); },
      done: (event) => { events.push('done'); expect(event.result.aiUsedFlag).toBe(false); },
      error: () => { events.push('error'); },
    });
    expect(disabled.defaultRunner!.askStream).not.toHaveBeenCalled();
    expect(events).toEqual(['accepted', 'delta', 'done']);

    const missing = makeService({ snapshotFailure: true });
    const result = await missing.service.ask({ body: '一个问题', anonId, ipKey: 'ip-hash', placementKey: 'post-detail', scopeSlug: 'post-a' });
    expect(result.aiUsedFlag).toBe(false);
    expect(missing.defaultRunner!.askStream).not.toHaveBeenCalled();
    expect(missing.repo.saveRun).toHaveBeenCalledWith(expect.objectContaining({ degradeReason: 'snapshot-unavailable' }));
  });

  it('模型没写完就到了预算上限：保留 partial 标记并照常交付', async () => {
    const defaultRunner: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async (_input, onText) => {
        onText('站里那篇讲花销的文章说，正常渠道一个月要一两百');
        return {
          answer: '站里那篇讲花销的文章说，正常渠道一个月要一两百',
          citations: [],
          sessionId: 'sdk-session-1',
          aiUsedFlag: true,
          partial: true,
          elapsedMs: 15_100,
        };
      }),
    };
    const h = makeService({ defaultRunner });
    const result = await h.service.ask({
      body: '花销大概多少？',
      anonId,
      ipKey: 'ip-hash',
      requestKey: 'public-key-partial',
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
    });
    expect(result.partial).toBe(true);
    expect(result.aiUsedFlag).toBe(true);
    expect(result.answer).toBe('站里那篇讲花销的文章说，正常渠道一个月要一两百');
    expect(h.fallback.ask).not.toHaveBeenCalled();
  });

  it('does not emit done or save a final answer after the visitor disconnects mid-stream', async () => {
    const defaultRunner: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async (_input, onText) => {
        onText('partial answer');
        return {
          answer: '规则模式回答。',
          citations: [],
          sessionId: 'sdk-abort',
          aiUsedFlag: false,
          elapsedMs: 10,
          degradeReason: 'client-abort' as const,
        };
      }),
    };
    const h = makeService({ defaultRunner });
    const events: string[] = [];
    const result = await h.service.askStream({
      body: '请给我一个建议', anonId, ipKey: 'ip-hash',
      placementKey: 'post-detail', scopeSlug: 'post-a',
      requestKey: 'public-abort-0001', signal: AbortSignal.abort(),
    }, {
      accepted: () => events.push('accepted'),
      delta: (event) => { events.push('delta'); expect(event.delta).toBe('partial answer'); },
      done: () => events.push('done'),
      error: (event) => { events.push('error'); expect(event.code).toBe('client-abort'); },
    });

    expect(events).toEqual(['accepted', 'delta', 'error']);
    expect(result.answer).toBe('partial answer');
    expect((h.conversations.setAssistantMessage as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0]).toMatchObject({
      body: 'partial answer', delivery: 'partial',
    });
    expect(h.repo.saveRun).not.toHaveBeenCalled();
  });

  it('/stop 中止在途 defaultRunner 请求并立即标记 attempt=cancelled 与 delivery=unknown', async () => {
    let seenSignal: AbortSignal | undefined;
    let releaseRunner!: () => void;
    const defaultRunner: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async (input, onText) => {
        seenSignal = input.signal;
        onText('生成到一半');
        await new Promise<void>((resolve) => {
          releaseRunner = resolve;
          input.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return {
          answer: '规则兜底',
          citations: [],
          sessionId: 'sdk-stopped',
          aiUsedFlag: false,
          elapsedMs: 5,
          degradeReason: 'client-abort' as const,
        };
      }),
    };
    const h = makeService({ defaultRunner });
    let capturedMessageId = '';
    let capturedAttemptId = '';
    const historyRef: { current: any } = { current: null };
    vi.mocked(h.conversations.detail).mockImplementation(async () => historyRef.current);

    const events: string[] = [];
    const pending = h.service.askStream({
      body: '请详细展开', anonId, ipKey: 'ip-hash',
      placementKey: 'post-detail', scopeSlug: 'post-a',
      requestKey: 'stop-inflight-0001',
    }, {
      accepted: (event) => {
        events.push('accepted');
        capturedMessageId = event.messageId;
        capturedAttemptId = event.attemptId;
        historyRef.current = {
          id: 'conv-1', anonId: hashAnonId(anonId), placementKey: 'post-detail', scopeSlug: 'post-a',
          createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', sdkSessions: [],
          turns: [{
            id: 'turn-1', conversationId: 'conv-1', seq: 1, requestKey: 'stop-inflight-0001', createdAt: '2026-12-01T00:00:00.000Z',
            attempts: [{ id: capturedAttemptId, turnId: 'turn-1', agentRevisionId: 'default-wiki-assistant', runId: null, state: 'pending', createdAt: '2026-12-01T00:00:00.000Z' }],
            messages: [{ id: capturedMessageId, turnId: 'turn-1', attemptId: capturedAttemptId, role: 'assistant', body: '生成到一半', delivery: 'partial', createdAt: '2026-12-01T00:00:00.000Z' }],
          }],
        };
      },
      delta: () => events.push('delta'),
      done: () => events.push('done'),
      error: (event) => { events.push(`error:${event.code}`); },
    });

    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    const stopStatus = await h.service.stopMessage(anonId, 'post-detail', 'post-a', capturedMessageId);
    expect(stopStatus).toEqual({ state: 'CANCELLED', confirmed: true });
    expect(seenSignal!.aborted).toBe(true);
    expect(h.conversations.setAttemptState).toHaveBeenCalledWith(capturedAttemptId, 'cancelled');
    expect(h.conversations.setAssistantMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: capturedMessageId,
      delivery: 'unknown',
      attemptId: capturedAttemptId,
    }));

    releaseRunner?.();
    await pending;
    expect(events).toEqual(['accepted', 'delta', 'error:user-stopped']);
    expect(h.repo.saveRun).not.toHaveBeenCalled();
  });

  it('placementManifest 对未知位置返回 404 placement-not-found', async () => {
    const h = makeService();
    await expect(h.service.placementManifest('unknown-placement', 'post-a')).rejects.toMatchObject({
      status: 404,
      response: { code: 'placement-not-found' },
    });
  });

  it('restores only same-visitor messages and hides answers from revisions no longer public', async () => {
    const h = makeService({
      historyDetail: {
        id: 'visitor-conversation', anonId: hashAnonId(anonId), placementKey: 'post-detail', scopeSlug: 'post-a',
        createdAt: '2026-09-24T00:00:00.000Z', updatedAt: '2026-09-24T00:00:00.000Z', sdkSessions: [{ agentRevisionId: 'default-wiki-assistant', sdkSessionId: 'private-sdk-session' }],
        turns: [{
          id: 'turn-1', conversationId: 'visitor-conversation', seq: 1, requestKey: 'opaque-request-key', createdAt: '2026-09-24T00:00:00.000Z',
          attempts: [
            { id: 'attempt-old', turnId: 'turn-1', agentRevisionId: 'revision-old', runId: 'private-run', state: 'generated', createdAt: '2026-09-24T00:00:01.000Z' },
            { id: 'attempt-current', turnId: 'turn-1', agentRevisionId: 'default-wiki-assistant', runId: null, state: 'generated', createdAt: '2026-09-24T00:00:02.000Z' },
            { id: 'attempt-stopped', turnId: 'turn-1', agentRevisionId: 'default-wiki-assistant', runId: null, state: 'cancelled', createdAt: '2026-09-24T00:00:03.000Z' },
          ],
          messages: [
            { id: 'visitor-message', turnId: 'turn-1', attemptId: null, role: 'visitor', body: '脱敏过的问题', delivery: 'ack', createdAt: '2026-09-24T00:00:00.000Z' },
            { id: 'old-answer', turnId: 'turn-1', attemptId: 'attempt-old', role: 'assistant', body: '不再公开的旧回答', delivery: 'ack', createdAt: '2026-09-24T00:00:01.000Z' },
            { id: 'current-answer', turnId: 'turn-1', attemptId: 'attempt-current', role: 'assistant', body: '当前公开成员的回答', delivery: 'sent', createdAt: '2026-09-24T00:00:02.000Z' },
            { id: 'stopped-answer', turnId: 'turn-1', attemptId: 'attempt-stopped', role: 'assistant', body: '用户停止前的片段', delivery: 'unknown', createdAt: '2026-09-24T00:00:03.000Z' },
          ],
        }],
      },
    });
    const history = await h.service.conversationHistory(anonId, 'post-detail', 'post-a');
    expect(history.messages).toMatchObject([
      { id: 'visitor-message', role: 'visitor', text: '脱敏过的问题' },
      { id: 'old-answer', role: 'assistant', text: '', delivery: 'unavailable', hidden: true },
      { id: 'current-answer', role: 'assistant', text: '当前公开成员的回答', member: { name: '站内助手', revision: 1 } },
      { id: 'stopped-answer', role: 'assistant', text: '用户停止前的片段', delivery: 'partial', stopped: true, member: { name: '站内助手', revision: 1 } },
    ]);
    expect(JSON.stringify(history)).not.toContain('private-sdk-session');
    expect(JSON.stringify(history)).not.toContain('private-run');
    expect(JSON.stringify(history)).not.toContain('default-wiki-assistant');
  });

  it('JEV 极速意图前置分流：在门禁与可引用校验通过后命中直接交付并过滤不可引用 slug，不触碰后端 runner', async () => {
    const mockJev = {
      isEnabled: () => true,
      check: vi.fn().mockResolvedValue({
        result: {
          answer: '围绕本文可直接参考 post-a 里的动作清单：',
          citations: [{ slug: 'post-a' }, { slug: 'private-post' }],
          sessionId: 'jev-fast-path-123',
          aiUsedFlag: true,
          elapsedMs: 80,
        },
        fastPathReason: 'action_stuck',
        latencyMs: 80,
      }),
    };
    const defaultRunner: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(),
    };
    const h = makeService({ defaultRunner });
    (h.service as any).jevFastPath = mockJev;

    const result = await h.service.ask({
      body: '我想做个网站但是卡住了',
      anonId: 'anon-test-1',
      ipKey: '127.0.0.1',
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
    });

    expect(result.answer).toContain('post-a');
    expect(result.citations).toEqual([{ slug: 'post-a' }]);
    expect(defaultRunner.askStream).not.toHaveBeenCalled();
    expect(h.fallback.ask).not.toHaveBeenCalled();
  });

  it('AI_ENABLED=false 时绝不调用 jevFastPath，直接诚实降级为 ai-disabled', async () => {
    const mockJev = { isEnabled: () => true, check: vi.fn() };
    const h = makeService({ aiEnabled: false });
    (h.service as any).jevFastPath = mockJev;

    const result = await h.service.ask({
      body: '你好',
      anonId: 'anon-ai-off',
      ipKey: '127.0.0.1',
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
    });

    expect(result.aiUsedFlag).toBe(false);
    expect(mockJev.check).not.toHaveBeenCalled();
    expect(h.fallback.ask).toHaveBeenCalled();
  });

  it('目标文章不可引用（content-not-citable）时绝不调用 jevFastPath，直接走规则降级', async () => {
    const mockJev = { isEnabled: () => true, check: vi.fn() };
    const defaultRunner: AssistantRunnerPort = { ask: vi.fn(), askStream: vi.fn() };
    const h = makeService({ defaultRunner });
    (h.service as any).jevFastPath = mockJev;

    const result = await h.service.ask({
      body: '你好',
      anonId: 'anon-not-citable',
      ipKey: '127.0.0.1',
      placementKey: 'post-detail',
      scopeSlug: 'private-post',
    });

    expect(result.aiUsedFlag).toBe(false);
    expect(mockJev.check).not.toHaveBeenCalled();
    expect(h.fallback.ask).toHaveBeenCalled();
  });

  it('无 Deployment 文章走 defaultRunner 成功流式问答、过滤引用并恢复默认助手历史', async () => {
    const defaultRunner: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async (input, onText) => {
        onText('这是文章 A ');
        onText('的核心方法。');
        return {
          answer: '这是文章 A 的核心方法。',
          citations: [{ slug: 'post-a' }, { slug: 'private-post' }],
          sessionId: 'default-sdk-1',
          aiUsedFlag: true,
          elapsedMs: 42,
        };
      }),
    };
    const h = makeService({
      defaultRunner,
      historyDetail: {
        id: 'visitor-conversation',
        anonId: hashAnonId(anonId),
        placementKey: 'post-detail',
        scopeSlug: 'post-a',
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
        sdkSessions: [{ agentRevisionId: 'default-wiki-assistant', sdkSessionId: 'default-sdk-1' }],
        turns: [{
          id: 'turn-1',
          conversationId: 'visitor-conversation',
          seq: 1,
          requestKey: 'req-default-1',
          createdAt: '2026-11-28T00:00:00.000Z',
          attempts: [{
            id: 'attempt-default',
            turnId: 'turn-1',
            agentRevisionId: 'default-wiki-assistant',
            runId: null,
            state: 'generated',
            createdAt: '2026-11-28T00:00:01.000Z',
          }],
          messages: [
            { id: 'v-1', turnId: 'turn-1', attemptId: null, role: 'visitor', body: '这篇文章讲了什么？', delivery: 'ack', createdAt: '2026-11-28T00:00:00.000Z' },
            { id: 'a-1', turnId: 'turn-1', attemptId: 'attempt-default', role: 'assistant', body: '这是文章 A 的核心方法。', delivery: 'sent', createdAt: '2026-11-28T00:00:01.000Z' },
          ],
        }],
      },
    });

    const manifest = await h.service.placementManifest('post-detail', 'post-a');
    expect(manifest).toMatchObject({
      available: true,
      aiEnabled: true,
      generation: 0,
      defaultMemberKey: 'default-wiki-assistant',
      members: [{ key: 'default-wiki-assistant', name: '站内助手', revision: 1, isDefault: true }],
    });

    const deltas: string[] = [];
    const doneResults: unknown[] = [];
    const result = await h.service.askStream({
      body: '这篇文章讲了什么？',
      anonId,
      ipKey: 'ip-hash',
      requestKey: 'default-post-q1',
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
    }, {
      accepted: () => {},
      delta: (e) => deltas.push(e.delta),
      done: (e) => doneResults.push(e.result),
      error: () => {},
    });

    expect(result).toMatchObject({
      answer: '这是文章 A 的核心方法。',
      citations: [{ slug: 'post-a' }],
      aiUsedFlag: true,
      sessionId: 'default-sdk-1',
    });
    expect(deltas).toEqual(['这是文章 A ', '的核心方法。']);
    expect(doneResults).toHaveLength(1);
    expect(defaultRunner.askStream).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: null, text: expect.stringContaining('post-a') }),
      expect.any(Function),
    );
    expect(h.conversations.linkSdkSession).toHaveBeenCalledWith(expect.objectContaining({
      agentRevisionId: 'default-wiki-assistant',
      sdkSessionId: 'default-sdk-1',
    }));
    expect(h.repo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      runner: 'harness',
      agentRevisionId: 'default-wiki-assistant',
      sessionId: 'default-sdk-1',
    }));

    const history = await h.service.conversationHistory(anonId, 'post-detail', 'post-a');
    expect(history.messages).toMatchObject([
      { id: 'v-1', role: 'visitor', text: '这篇文章讲了什么？' },
      { id: 'a-1', role: 'assistant', text: '这是文章 A 的核心方法。', member: { name: '站内助手', revision: 1 } },
    ]);
    expect(history.messages[1]).not.toHaveProperty('hidden', true);
  });

  it('defaultRunner 降级文本只 emitDelta 一次不双发', async () => {
    const runnerDirectFallback: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async (_input, onText) => {
        onText('规则模式兜底。');
        return { answer: '规则模式兜底。', citations: [], sessionId: 'rule-1', aiUsedFlag: false, elapsedMs: 5, degradeReason: 'timeout' as const };
      }),
    };
    const h1 = makeService({ defaultRunner: runnerDirectFallback });
    const d1: string[] = [];
    await h1.service.askStream({
      body: '降级测试一', anonId, ipKey: 'ip-hash', requestKey: 'default-degrade-1',
      placementKey: 'post-detail', scopeSlug: 'post-a',
    }, { accepted: () => {}, delta: (e) => d1.push(e.delta), done: () => {}, error: () => {} });
    expect(d1).toEqual(['规则模式兜底。']);

    const runnerSilentFallback: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async () => ({
        answer: '规则模式兜底二。', citations: [], sessionId: 'rule-2', aiUsedFlag: false, elapsedMs: 5, degradeReason: 'queue-full' as const,
      })),
    };
    const h2 = makeService({ defaultRunner: runnerSilentFallback });
    const d2: string[] = [];
    await h2.service.askStream({
      body: '降级测试二', anonId, ipKey: 'ip-hash', requestKey: 'default-degrade-2',
      placementKey: 'post-detail', scopeSlug: 'post-a',
    }, { accepted: () => {}, delta: (e) => d2.push(e.delta), done: () => {}, error: () => {} });
    expect(d2).toEqual(['规则模式兜底二。']);
  });

  it('AI-1 文章（不在可引快照）返回 available: false 且提问降级为 content-not-citable', async () => {
    const defaultRunner: AssistantRunnerPort = { ask: vi.fn(), askStream: vi.fn() };
    const h = makeService({ defaultRunner });

    const manifest = await h.service.placementManifest('post-detail', 'ai-1-private-read');
    expect(manifest).toMatchObject({ available: false, members: [] });

    const result = await h.service.ask({
      body: '这篇 AI-1 文章写了什么？',
      anonId,
      ipKey: 'ip-hash',
      requestKey: 'ai1-not-citable-1',
      placementKey: 'post-detail',
      scopeSlug: 'ai-1-private-read',
    });
    expect(result.aiUsedFlag).toBe(false);
    expect(defaultRunner.askStream).not.toHaveBeenCalled();
    expect(defaultRunner.ask).not.toHaveBeenCalled();
    expect(h.repo.saveRun).toHaveBeenCalledWith(expect.objectContaining({ degradeReason: 'content-not-citable' }));
  });

  it('全站搜索升级（site-search / site-public）无 Deployment 时也走 defaultRunner 实时流式', async () => {
    const defaultRunner: AssistantRunnerPort = {
      ask: vi.fn(),
      askStream: vi.fn(async (input, onText) => {
        expect(input.text).toBe('小电脑怎么散热');
        onText('加个风扇。');
        return {
          answer: '加个风扇。',
          citations: [{ slug: 'post-a' }],
          sessionId: 'site-search-session',
          aiUsedFlag: true,
          elapsedMs: 12,
        };
      }),
    };
    const h = makeService({ defaultRunner });
    const manifest = await h.service.placementManifest('site-search', 'site-public');
    expect(manifest).toMatchObject({ available: true, defaultMemberKey: 'default-wiki-assistant' });

    const deltas: string[] = [];
    const result = await h.service.askStream(
      {
        body: '小电脑怎么散热',
        anonId,
        ipKey: 'ip-hash',
        requestKey: 'site-search-stream-1',
        placementKey: 'site-search',
        scopeSlug: 'site-public',
      },
      { accepted: () => {}, delta: (e) => deltas.push(e.delta), done: () => {}, error: () => {} },
    );
    expect(result.aiUsedFlag).toBe(true);
    expect(deltas).toEqual(['加个风扇。']);
  });
});
