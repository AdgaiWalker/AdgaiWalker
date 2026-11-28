import { describe, expect, it, beforeAll } from 'vitest';
import {
  consumesGuestQuota,
  isValidClueBody,
  ruleNextStep,
} from '@walker/shared';
import { IntakeService } from './intake/intake.service';
import type { PrismaPort } from './ports/prisma.port';
import { PrismaClient } from '@prisma/client';
import { PrismaClueRepository } from './adapters/prisma-clue.repository';
import { PrismaGuestQuotaAdapter } from './adapters/prisma-guest-quota.adapter';
import { RuleNextStepAdapter } from './adapters/rule-nextstep.adapter';
import { InMemoryRateLimiter } from './adapters/memory-rate-limit.adapter';
import { PrismaFeatureEventAdapter } from './adapters/prisma-feature-event.adapter';
import { newId } from './common/ids';

const url = process.env.DATABASE_URL;

describe.runIf(Boolean(url))('提问卡口核集成（Intake + 访客配额原子预留）', () => {
  let prismaPort: PrismaPort;
  let intake: IntakeService;
  let client: PrismaClient;

  beforeAll(() => {
    client = new PrismaClient({ datasources: { db: { url: url! } } });
    prismaPort = {
      getClient: () => client,
      isWritable: () => true,
      ping: async () => {
        await client.$queryRaw`SELECT 1`;
        return true;
      },
    };
    const clueRepo = new PrismaClueRepository(prismaPort);
    const events = new PrismaFeatureEventAdapter(prismaPort);
    const guest = new PrismaGuestQuotaAdapter(prismaPort);
    const rate = new InMemoryRateLimiter();
    const next = new RuleNextStepAdapter();
    intake = new IntakeService(
      prismaPort,
      clueRepo,
      next,
      rate,
      guest,
      events,
    );
  });

  it('shared 规则：短正文非法；nextStep 非空；配额消费判定符合长度门禁', () => {
    expect(isValidClueBody('')).toBe(false);
    expect(isValidClueBody('a')).toBe(true);
    expect(consumesGuestQuota('ab')).toBe(false);
    expect(consumesGuestQuota('想学AI')).toBe(true);
    expect(ruleNextStep('想学AI').nextStep.length).toBeGreaterThanOrEqual(4);
  });

  it('intake 走规则兜底并落库线索', async () => {
    const anonId = `anon-${newId()}`;
    const ipKey = `ip-${newId()}`;
    const r = await intake.intake({
      body: '想学 AI 入门从哪开始比较好',
      source: 'tools-visitor',
      anonId,
      ipKey,
    });
    expect(r.nextStep.length).toBeGreaterThanOrEqual(4);
    expect(r.aiUsedFlag).toBe(false);
    expect(await client.clue.count({ where: { id: r.clueId } })).toBe(1);
  });

  it('游客在配额耗尽后完整 intake → guest-quota-exceeded', async () => {
    const prevQuota = process.env.WALKER_GUEST_INTAKE_QUOTA;
    process.env.WALKER_GUEST_INTAKE_QUOTA = '1';
    try {
      const anonId = `anon-q-${newId()}`;
      const ipKey = `ip-q-${newId()}`;
      await intake.intake({
        body: '第一次完整问答场景描述足够长',
        anonId,
        ipKey,
      });
      await expect(
        intake.intake({
          body: '第二次应被配额拦住的场景描述',
          anonId,
          ipKey: `ip-q2-${newId()}`,
        }),
      ).rejects.toSatisfy(
        (e: { getResponse?: () => { code?: string } }) =>
          e.getResponse?.()?.code === 'guest-quota-exceeded',
      );
    } finally {
      if (prevQuota === undefined) delete process.env.WALKER_GUEST_INTAKE_QUOTA;
      else process.env.WALKER_GUEST_INTAKE_QUOTA = prevQuota;
    }
  });

  it('并发同游客 intake：配额恰好消费一次，只落一条线索，拒绝不留孤儿', async () => {
    const prevQuota = process.env.WALKER_GUEST_INTAKE_QUOTA;
    process.env.WALKER_GUEST_INTAKE_QUOTA = '1';
    try {
      const anonId = `anon-race-${newId()}`;
      const results = await Promise.allSettled([
        intake.intake({ body: '并发场景第一问描述足够长', anonId, ipKey: `ip-r1-${newId()}` }),
        intake.intake({ body: '并发场景第二问描述足够长', anonId, ipKey: `ip-r2-${newId()}` }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const quotaRejected = results.filter(
        (r) =>
          r.status === 'rejected' &&
          (r.reason as { getResponse?: () => { code?: string } })?.getResponse?.()?.code === 'guest-quota-exceeded',
      );
      expect(fulfilled).toHaveLength(1);
      expect(quotaRejected).toHaveLength(1);

      const quotaRow = await client.guestQuota.findUnique({ where: { anonId } });
      expect(quotaRow?.usedCount).toBe(1);
      expect(await client.clue.count({ where: { anonId } })).toBe(1);

      await expect(
        intake.intake({ body: '第三次同样应被配额拦住', anonId, ipKey: `ip-r3-${newId()}` }),
      ).rejects.toSatisfy(
        (e: { getResponse?: () => { code?: string } }) =>
          e.getResponse?.()?.code === 'guest-quota-exceeded',
      );
      expect(await client.clue.count({ where: { anonId } })).toBe(1);
    } finally {
      if (prevQuota === undefined) delete process.env.WALKER_GUEST_INTAKE_QUOTA;
      else process.env.WALKER_GUEST_INTAKE_QUOTA = prevQuota;
    }
  });

  it('无存储时写路径 storage-unavailable', async () => {
    const empty: PrismaPort = {
      getClient: () => null,
      isWritable: () => false,
      ping: async () => false,
    };
    const svc = new IntakeService(
      empty,
      new PrismaClueRepository(empty),
      new RuleNextStepAdapter(),
      new InMemoryRateLimiter(),
      new PrismaGuestQuotaAdapter(empty),
      new PrismaFeatureEventAdapter(empty),
    );
    await expect(
      svc.intake({ body: '足够长的线索正文', anonId: 'anon-empty', ipKey: 'ip-empty' }),
    ).rejects.toSatisfy(
      (e: { getResponse?: () => { code?: string } }) =>
        e.getResponse?.()?.code === 'storage-unavailable',
    );
  });
});
