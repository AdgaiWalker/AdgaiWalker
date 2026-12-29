import {
  describe,
  expect,
  it,
  vi,
  beforeEach } from 'vitest';
import { IntakeService } from './intake.service';
import type { PrismaAdapter,
} from '../adapters/prisma.adapter';
import type { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import type { NextStepStrategyPort } from '../ports/nextstep.port';
import type { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import type { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import type { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';

describe('IntakeService', () => {
  let prisma: PrismaAdapter;
  let clues: PrismaClueRepository;
  let nextStep: NextStepStrategyPort;
  let rateLimit: InMemoryRateLimiter;
  let guestQuota: PrismaGuestQuotaAdapter;
  let events: PrismaFeatureEventAdapter;
  let service: IntakeService;

  beforeEach(() => {
    prisma = {
      isWritable: vi.fn().mockReturnValue(true),
    } as unknown as PrismaAdapter;

    clues = {
      create: vi.fn().mockResolvedValue({ id: 'clue-123', poolStatus: 'candidate' }),
    } as unknown as PrismaClueRepository;

    nextStep = {
      generate: vi.fn().mockResolvedValue({
        nextStep: '生成实际行动步骤',
        bucketId: 'learn-ai',
        aiUsedFlag: true,
      }),
    } as unknown as NextStepStrategyPort;

    rateLimit = {
      consume: vi.fn().mockReturnValue(true),
    } as unknown as InMemoryRateLimiter;

    guestQuota = {
      isExhausted: vi.fn().mockResolvedValue(false),
      consume: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(undefined),
      getUsedCount: vi.fn().mockResolvedValue(0),
    } as unknown as PrismaGuestQuotaAdapter;

    events = {
      record: vi.fn().mockResolvedValue(undefined),
    } as unknown as PrismaFeatureEventAdapter;

    service = new IntakeService(
      prisma,
      clues,
      nextStep,
      rateLimit,
      guestQuota,
      events,
    );
  });

  it('真实行动卡点（我想学AI不知从何开始）：走完整通道，扣减 1 次配额并写入线索池', async () => {
    const result = await service.intake({
      body: '我想学AI但不知从何开始搭建知识库',
      anonId: 'visitor-003',
      ipKey: '127.0.0.1',
      visitId: 'visit-abc-1234',
      clientRequestId: 'req-xyz-5678',
    });

    expect(result.clueId).toBe('clue-123');
    expect(result.nextStep).toBe('生成实际行动步骤');
    expect(guestQuota.consume).toHaveBeenCalledWith('visitor-003');
    expect(clues.create).toHaveBeenCalled();
    expect(nextStep.generate).toHaveBeenCalled();

    const recordCalls = vi.mocked(events.record).mock.calls.map((c) => c[0]);
    expect(recordCalls[0]).toMatchObject({
      featureKey: 'match.intake',
      event: 'attempt',
      props: { visitId: 'visit-abc-1234', clientRequestId: 'req-xyz-5678' },
    });
    expect(recordCalls[1]).toMatchObject({
      featureKey: 'match.intake',
      event: 'success',
      props: {
        clueId: 'clue-123',
        visitId: 'visit-abc-1234',
        clientRequestId: 'req-xyz-5678',
        bucketId: 'learn-ai',
        aiUsedFlag: true,
        degradeReason: null,
        answer: '生成实际行动步骤',
        interrupted: false,
      },
    });
    // 不得预先写入盲区/流失标签
    const serialized = JSON.stringify(recordCalls[1].props);
    expect(serialized).not.toMatch(/dropoff|blindspot|friction|good_exit/);
  });

  it('success 事件完整记录长 answer 不截断，且透传模型与 token 遥测', async () => {
    const longAnswer = '完整行动建议：'.repeat(80);
    vi.mocked(nextStep.generate).mockResolvedValueOnce({
      nextStep: longAnswer,
      bucketId: 'coding',
      aiUsedFlag: true,
      degradeReason: null,
      elapsedMs: 123,
      firstChunkMs: 45,
      model: 'gemini-3.5-flash-lite',
      tokensIn: 210,
      tokensOut: 95,
      citations: [{ slug: 'post-a', title: '文章 A' }],
    });

    await service.intake({
      body: '帮我拆解一下这个问题',
      anonId: 'visitor-telemetry',
      ipKey: '127.0.0.1',
      visitId: 'visit-tel-001',
      clientRequestId: 'req-tel-001',
    });

    const successCall = vi.mocked(events.record).mock.calls.find((c) => c[0].event === 'success')?.[0];
    expect(successCall?.props).toMatchObject({
      clueId: 'clue-123',
      visitId: 'visit-tel-001',
      clientRequestId: 'req-tel-001',
      bucketId: 'coding',
      aiUsedFlag: true,
      degradeReason: null,
      elapsedMs: 123,
      firstChunkMs: 45,
      model: 'gemini-3.5-flash-lite',
      tokensIn: 210,
      tokensOut: 95,
      citations: [{ slug: 'post-a', title: '文章 A' }],
      answer: longAnswer,
      interrupted: false,
    });
  });

  it('nextStep.generate 抛错时释放已预扣配额，不留反向孤儿', async () => {
    vi.mocked(nextStep.generate).mockRejectedValueOnce(new Error('nextstep-boom'));
    await expect(
      service.intake({
        body: '我想给接口增加流式输出但报错了',
        anonId: 'visitor-fail',
        ipKey: '127.0.0.1',
      }),
    ).rejects.toThrow('nextstep-boom');
    expect(guestQuota.consume).toHaveBeenCalledWith('visitor-fail');
    expect(guestQuota.release).toHaveBeenCalledWith('visitor-fail');
  });

  it('客户端中止时释放配额并写入 failCode=client-abort 的 match.intake 事件（不写规则兜底文本）', async () => {
    const controller = new AbortController();
    vi.mocked(nextStep.generate).mockImplementationOnce(async (_body, options) => {
      options?.onNextStepDelta?.('部分流式');
      controller.abort();
      throw new Error('runner-aborted');
    });

    await expect(
      service.intake({
        body: '我想排查流式接口为什么中途断掉了',
        anonId: 'visitor-abort',
        ipKey: '127.0.0.1',
        visitId: 'visit-abort-1',
        clientRequestId: 'req-abort-1',
        signal: controller.signal,
        onDelta: () => {},
      }),
    ).rejects.toThrow('runner-aborted');

    expect(guestQuota.release).toHaveBeenCalledWith('visitor-abort');
    expect(clues.create).not.toHaveBeenCalled();
    const failCall = vi.mocked(events.record).mock.calls.find((c) => c[0].event === 'fail')?.[0];
    expect(failCall).toMatchObject({
      featureKey: 'match.intake',
      event: 'fail',
      actorType: 'guest',
      failCode: 'client-abort',
      props: {
        visitId: 'visit-abort-1',
        clientRequestId: 'req-abort-1',
        interrupted: true,
        degradeReason: 'client-abort',
        bucketId: null,
        aiUsedFlag: false,
        model: null,
        tokensIn: 0,
        tokensOut: 0,
        citations: [],
        answer: '部分流式',
      },
    });
    expect(typeof failCall?.props?.waitMs).toBe('number');
    expect(typeof failCall?.props?.firstChunkMs).toBe('number');

    // 未收到任何 chunk 即中止时 answer 必须为 null
    vi.mocked(events.record).mockClear();
    const controller2 = new AbortController();
    vi.mocked(nextStep.generate).mockImplementationOnce(async () => {
      controller2.abort();
      throw new Error('runner-aborted');
    });
    await expect(
      service.intake({
        body: '还未吐字就取消的请求',
        anonId: 'visitor-abort-empty',
        ipKey: '127.0.0.1',
        visitId: 'visit-abort-2',
        clientRequestId: 'req-abort-2',
        signal: controller2.signal,
        onDelta: () => {},
      }),
    ).rejects.toThrow('runner-aborted');

    const failCall2 = vi.mocked(events.record).mock.calls.find((c) => c[0].event === 'fail')?.[0];
    expect(failCall2?.props).toMatchObject({
      visitId: 'visit-abort-2',
      clientRequestId: 'req-abort-2',
      interrupted: true,
      degradeReason: 'client-abort',
      firstChunkMs: null,
      answer: null,
    });
  });

  it('透传 onDelta 与 signal 供 /intake/stream 逐段流出', async () => {
    vi.mocked(nextStep.generate).mockImplementation(async (_body, options) => {
      options?.onNextStepDelta?.('第一步；');
      options?.onNextStepDelta?.('第二步');
      return {
        nextStep: '第一步；第二步',
        bucketId: 'coding',
        aiUsedFlag: true,
      };
    });
    const deltas: string[] = [];
    const controller = new AbortController();
    const result = await service.intake({
      body: '我想给接口增加流式输出',
      anonId: 'visitor-stream',
      ipKey: '127.0.0.1',
      signal: controller.signal,
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(['第一步；', '第二步']);
    expect(result.nextStep).toBe('第一步；第二步');
  });

  it('访客配额已耗尽时：行动卡点受配额拦截并抛出 guest-quota-exceeded', async () => {
    vi.mocked(guestQuota.isExhausted).mockResolvedValue(true);

    await expect(
      service.intake({
        body: '我想搭建一个知识库选型卡住了怎么办',
        anonId: 'exhausted-visitor',
        ipKey: '127.0.0.1',
      }),
    ).rejects.toSatisfy((e: any) => e.getResponse?.()?.code === 'guest-quota-exceeded');
  });

  it('超长正文（>400 字）直接拒绝；带 sessionId 的短句续聊同样计入配额', async () => {
    await expect(
      service.intake({
        body: 'x'.repeat(401),
        anonId: 'long-visitor',
        ipKey: '127.0.0.1',
      }),
    ).rejects.toSatisfy((e: any) => e.getResponse?.()?.message === 'clue-body-too-long');

    await service.intake({
      body: '继续',
      sessionId: 'v1_prev',
      anonId: 'short-续聊',
      ipKey: '127.0.0.1',
    });
    expect(guestQuota.consume).toHaveBeenCalledWith('short-续聊');
  });
});
