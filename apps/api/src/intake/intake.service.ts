import {
  Inject,
  Injectable,
  Optional } from '@nestjs/common';
import {
  assertClueBody,
  consumesGuestQuota,
  FEATURE_FAIL_CODES,
  isClueSource,
  RATE_LIMITS,
  type ClueSource,
  } from '@walker/shared';
import { newId } from '../common/ids';
import {
  guestQuotaExceeded,
  rateLimited,
  storageUnavailable,
  validationError,
  } from '../common/http-error';
import { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import {
  NEXT_STEP_STRATEGY,
  type NextStepStrategyPort,
} from '../ports/nextstep.port';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import {
  JevFastPathService,
  recordQuotaExempt,
  type JevFastPathDecision,
} from '../assistant/jev-fast-path.service';

export interface IntakeInput {
  body: string;
  source?: string;
  anonId: string;
  ipKey: string;
  isAuthenticated?: boolean;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

@Injectable()
export class IntakeService {
  private readonly fastPath: JevFastPathService;

  constructor(
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Inject(PrismaClueRepository) private readonly clues: PrismaClueRepository,
    @Inject(NEXT_STEP_STRATEGY) private readonly nextStep: NextStepStrategyPort,
    @Inject(InMemoryRateLimiter) private readonly rateLimit: InMemoryRateLimiter,
    @Inject(PrismaGuestQuotaAdapter) private readonly guestQuota: PrismaGuestQuotaAdapter,
    @Inject(PrismaFeatureEventAdapter) private readonly events: PrismaFeatureEventAdapter,
    @Optional() @Inject(JevFastPathService) jevFastPath?: JevFastPathService,
  ) {
    this.fastPath = jevFastPath ?? new JevFastPathService();
  }

  async intake(input: IntakeInput) {
    const actorType = input.isAuthenticated ? 'user' : 'guest';
    await this.recordEvent('attempt', actorType);

    if (!this.prisma.isWritable()) {
      await this.recordEvent('fail', actorType, { failCode: FEATURE_FAIL_CODES.storageUnavailable });
      throw storageUnavailable();
    }

    const limit = input.isAuthenticated
      ? RATE_LIMITS.userPerWindow
      : RATE_LIMITS.guestPerWindow;
    if (!this.rateLimit.consume(`intake:${input.ipKey}`, limit, RATE_LIMITS.windowSeconds)) {
      await this.recordEvent('fail', actorType, { failCode: FEATURE_FAIL_CODES.rateLimited });
      throw rateLimited();
    }

    // JEV Fast-Path 轻量意图前置分流与额度豁免 (Quota Exemption)
    // 礼貌问候、站点/站主/模型说明、提示词防御直接极速直出，不扣减 15 次额度，不污染线索池
    if (this.fastPath.isEnabled()) {
      const hit = await this.fastPath.check(input.body);
      if (hit && hit.fastPathReason !== 'action_stuck') {
        recordQuotaExempt();
        input.onDelta?.(hit.result.answer);
        await this.recordEvent('success', actorType, {
          props: { fastPathReason: hit.fastPathReason, quotaExempt: true },
        });
        return this.buildQuotaExemptResult(hit);
      }
    }

    try {
      assertClueBody(input.body);
    } catch {
      await this.recordEvent('fail', actorType, { failCode: FEATURE_FAIL_CODES.validationError });
      throw validationError('clue-body-too-short');
    }

    // 少于 4 字视为轻量问候/试探，允许发送但不扣减访客 30 天完整体验配额
    const shouldConsumeQuota = !input.isAuthenticated && consumesGuestQuota(input.body);

    if (shouldConsumeQuota && (await this.guestQuota.isExhausted(input.anonId))) {
      await this.recordEvent('fail', actorType, { failCode: FEATURE_FAIL_CODES.guestQuotaExceeded });
      throw guestQuotaExceeded();
    }

    const sourceRaw = input.source ?? 'tools-visitor';
    if (!isClueSource(sourceRaw)) {
      throw validationError('invalid-source');
    }
    const source = sourceRaw as ClueSource;

    // 预留/释放语义：先原子扣配额，配额拒绝时不产生任何线索；
    // AI 调用留在预留之后、建线索之前（不进事务）；建线索失败补偿释放，
    // 不留「扣了次数没线索」的反向孤儿。模型消耗无法回滚，属已知边界。
    if (shouldConsumeQuota && !(await this.guestQuota.consume(input.anonId))) {
      await this.recordEvent('fail', actorType, { failCode: FEATURE_FAIL_CODES.guestQuotaExceeded });
      throw guestQuotaExceeded();
    }

    const step = await this.nextStep.generate(input.body.trim(), {
      history: input.history,
      sessionId: input.sessionId,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onDelta ? { onNextStepDelta: input.onDelta } : {}),
    });
    if (input.signal?.aborted) {
      await this.releaseQuotaIfNeeded(shouldConsumeQuota, input.anonId);
      throw new Error('intake-aborted');
    }
    let clue;
    try {
      clue = await this.clues.create({
        id: newId(),
        body: input.body.trim(),
        source,
        poolStatus: 'candidate',
        anonId: input.isAuthenticated ? null : input.anonId,
      });
    } catch (error) {
      await this.releaseQuotaIfNeeded(shouldConsumeQuota, input.anonId);
      throw error;
    }

    await this.recordEvent('success', actorType, {
      props: { clueId: clue.id, bucketId: step.bucketId },
    });

    return {
      clueId: clue.id,
      nextStep: step.nextStep,
      bucketId: step.bucketId,
      aiUsedFlag: step.aiUsedFlag,
      suggestedSlug: step.suggestedSlug ?? null,
      suggestedTitle: step.suggestedTitle ?? null,
      poolStatus: clue.poolStatus,
      sessionId: step.sessionId ?? input.sessionId ?? null,
      quickReplies: step.quickReplies ?? [],
    };
  }

  private recordEvent(
    event: 'attempt' | 'success' | 'fail',
    actorType: 'user' | 'guest',
    extra: { failCode?: string; props?: Record<string, unknown> } = {},
  ) {
    return this.events.record({
      id: newId(),
      featureKey: 'match.intake',
      event,
      actorType,
      ...(extra.failCode ? { failCode: extra.failCode } : {}),
      ...(extra.props ? { props: extra.props } : {}),
    });
  }

  private async releaseQuotaIfNeeded(shouldConsumeQuota: boolean, anonId: string): Promise<void> {
    if (!shouldConsumeQuota) return;
    await this.guestQuota.release(anonId).catch(() => {});
  }

  private buildQuotaExemptResult(hit: JevFastPathDecision) {
    return {
      clueId: `exempt-${newId()}`,
      nextStep: hit.result.answer,
      bucketId: 'general_start',
      aiUsedFlag: hit.result.aiUsedFlag,
      suggestedSlug: hit.result.citations?.[0]?.slug ?? null,
      suggestedTitle: null,
      poolStatus: 'candidate',
      quickReplies: [
        '想做个小项目但不知从哪起步',
        '在学 AI 找实用场景',
        '在做开发卡在具体报错',
      ],
    };
  }
}
