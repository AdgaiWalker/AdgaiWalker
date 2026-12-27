import {
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  assertClueBody,
  consumesGuestQuota,
  isClueSource,
  type ClueSource,
} from '@walker/shared/assistant';
import { FEATURE_FAIL_CODES, RATE_LIMITS } from '@walker/shared/ops';
import { newId } from '../common/crypto';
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

export interface IntakeInput {
  body: string;
  source?: string;
  anonId: string;
  ipKey: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

@Injectable()
export class IntakeService {
  constructor(
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Inject(PrismaClueRepository) private readonly clues: PrismaClueRepository,
    @Inject(NEXT_STEP_STRATEGY) private readonly nextStep: NextStepStrategyPort,
    @Inject(InMemoryRateLimiter) private readonly rateLimit: InMemoryRateLimiter,
    @Inject(PrismaGuestQuotaAdapter) private readonly guestQuota: PrismaGuestQuotaAdapter,
    @Inject(PrismaFeatureEventAdapter) private readonly events: PrismaFeatureEventAdapter,
  ) {}

  async intake(input: IntakeInput) {
    await this.recordEvent('attempt');

    if (!this.prisma.isWritable()) {
      await this.recordEvent('fail', { failCode: FEATURE_FAIL_CODES.storageUnavailable });
      throw storageUnavailable();
    }

    if (!this.rateLimit.consume(`intake:${input.ipKey}`, RATE_LIMITS.guestPerWindow, RATE_LIMITS.windowSeconds)) {
      await this.recordEvent('fail', { failCode: FEATURE_FAIL_CODES.rateLimited });
      throw rateLimited();
    }

    try {
      assertClueBody(input.body);
    } catch {
      await this.recordEvent('fail', { failCode: FEATURE_FAIL_CODES.validationError });
      throw validationError('clue-body-too-short');
    }

    // 少于 4 字视为轻量问候/试探，允许发送但不扣减访客 30 天完整体验配额
    const shouldConsumeQuota = consumesGuestQuota(input.body);

    if (shouldConsumeQuota && (await this.guestQuota.isExhausted(input.anonId))) {
      await this.recordEvent('fail', { failCode: FEATURE_FAIL_CODES.guestQuotaExceeded });
      throw guestQuotaExceeded();
    }

    const sourceRaw = input.source ?? 'tools-visitor';
    if (!isClueSource(sourceRaw)) {
      throw validationError('invalid-source');
    }
    const source = sourceRaw as ClueSource;

    // 预留/释放语义：先原子扣配额；nextStep、abort 或建线索任一失败均补偿释放。
    if (shouldConsumeQuota && !(await this.guestQuota.consume(input.anonId))) {
      await this.recordEvent('fail', { failCode: FEATURE_FAIL_CODES.guestQuotaExceeded });
      throw guestQuotaExceeded();
    }

    let step;
    let clue;
    try {
      step = await this.nextStep.generate(input.body.trim(), {
        history: input.history,
        sessionId: input.sessionId,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onDelta ? { onNextStepDelta: input.onDelta } : {}),
      });
      if (input.signal?.aborted) {
        throw new Error('intake-aborted');
      }
      clue = await this.clues.create({
        id: newId(),
        body: input.body.trim(),
        source,
        poolStatus: 'candidate',
        anonId: input.anonId,
      });
    } catch (error) {
      await this.releaseQuotaIfNeeded(shouldConsumeQuota, input.anonId);
      throw error;
    }

    await this.recordEvent('success', {
      props: { clueId: clue.id, bucketId: step.bucketId },
    });

    return {
      clueId: clue.id,
      nextStep: step.nextStep,
      bucketId: step.bucketId,
      aiUsedFlag: step.aiUsedFlag,
      suggestedSlug: step.suggestedSlug ?? null,
      suggestedTitle: step.suggestedTitle ?? null,
      citations: step.citations ?? [],
      degradeReason: step.degradeReason ?? null,
      poolStatus: clue.poolStatus,
      sessionId: step.sessionId ?? input.sessionId ?? null,
      quickReplies: step.quickReplies ?? [],
    };
  }

  private recordEvent(
    event: 'attempt' | 'success' | 'fail',
    extra: { failCode?: string; props?: Record<string, unknown> } = {},
  ) {
    return this.events.record({
      id: newId(),
      featureKey: 'match.intake',
      event,
      actorType: 'guest',
      ...(extra.failCode ? { failCode: extra.failCode } : {}),
      ...(extra.props ? { props: extra.props } : {}),
    });
  }

  private async releaseQuotaIfNeeded(shouldConsumeQuota: boolean, anonId: string): Promise<void> {
    if (!shouldConsumeQuota) return;
    await this.guestQuota.release(anonId).catch(() => {});
  }
}
