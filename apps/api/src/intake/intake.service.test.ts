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
    });

    expect(result.clueId).toBe('clue-123');
    expect(result.nextStep).toBe('生成实际行动步骤');
    expect(guestQuota.consume).toHaveBeenCalledWith('visitor-003');
    expect(clues.create).toHaveBeenCalled();
    expect(nextStep.generate).toHaveBeenCalled();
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
});
