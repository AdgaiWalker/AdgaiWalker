import {
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  assertClueBody,
  consumesGuestQuota,
  isClueSource,
  type ClueSource,
  type IntelligentUiBlock,
} from '@walker/shared/assistant';
import { FEATURE_FAIL_CODES, RATE_LIMITS } from '@walker/shared/ops';
import { newId } from '../common/crypto';
import {
  guestQuotaExceeded,
  rateLimited,
  storageUnavailable,
  validationError,
  } from '../common/http-error';
import { todayCN } from '../assistant/assistant-common';
import { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import {
  NEXT_STEP_STRATEGY,
  type NextStepStrategyPort,
} from '../ports/nextstep.port';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import type { VerifiedCuspnowUser } from '../auth/cuspnow-jwt.verifier';

export interface IntakeInput {
  body: string;
  source?: string;
  anonId: string;
  ipKey: string;
  authenticatedUser?: VerifiedCuspnowUser | null;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string;
  visitId?: string;
  clientRequestId?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onStatus?: (text: string) => void;
  onUiBlock?: (block: IntelligentUiBlock) => void;
  onUiRetract?: (id: string) => void;
}

const CORRELATION_ID_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;

function resolveIntakeIpDailyLimit(): number {
  const configured = Number(process.env.WALKER_INTAKE_IP_DAILY_LIMIT);
  return Number.isFinite(configured) && configured > 0
    ? Math.trunc(configured)
    : RATE_LIMITS.intakeIpDaily;
}

export function resolveAuthenticatedDailyLimit(): number {
  const configured = Number(process.env.WALKER_INTAKE_USER_DAILY_LIMIT);
  return Number.isFinite(configured) && configured > 0 ? Math.trunc(configured) : 30;
}

function normalizeCorrelationId(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !CORRELATION_ID_RE.test(trimmed)) return null;
  return trimmed;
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
    const visitId = normalizeCorrelationId(input.visitId);
    const clientRequestId = normalizeCorrelationId(input.clientRequestId);
    const correlationProps: Record<string, unknown> = {
      ...(visitId ? { visitId } : {}),
      ...(clientRequestId ? { clientRequestId } : {}),
    };
    const hasCorrelationProps = Object.keys(correlationProps).length > 0;

    const isAuthenticated = Boolean(input.authenticatedUser);
    const actorType: 'guest' | 'user' = isAuthenticated ? 'user' : 'guest';
    await this.recordEvent('attempt', hasCorrelationProps ? { props: correlationProps } : {}, actorType);

    if (!this.prisma.isWritable()) {
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.storageUnavailable,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw storageUnavailable();
    }

    // P0-7: Signed-in CuspNow users use per-user sliding window & daily quota keys
    // so campus/office shared NAT IPs never block authenticated users.
    const rateOk = isAuthenticated
      ? this.rateLimit.consume(
          `intake:user:${input.authenticatedUser!.sub}`,
          Math.max(RATE_LIMITS.guestPerWindow * 2, 12),
          RATE_LIMITS.windowSeconds,
        ) &&
        this.rateLimit.consume(
          `intake:user-day:${todayCN()}:${input.authenticatedUser!.sub}`,
          resolveAuthenticatedDailyLimit(),
          RATE_LIMITS.dailyWindowSeconds,
        )
      : this.rateLimit.consume(`intake:${input.ipKey}`, RATE_LIMITS.guestPerWindow, RATE_LIMITS.windowSeconds) &&
        this.rateLimit.consume(
          `intake:ip-day:${todayCN()}:${input.ipKey}`,
          resolveIntakeIpDailyLimit(),
          RATE_LIMITS.dailyWindowSeconds,
        );

    if (!rateOk) {
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.rateLimited,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw rateLimited();
    }

    try {
      assertClueBody(input.body);
    } catch (err) {
      const code =
        err instanceof Error && err.message.includes('clue-body-too-long')
          ? 'clue-body-too-long'
          : 'clue-body-too-short';
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.validationError,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw validationError(code);
    }

    // 仅首轮极短问候（<4 字且无会话/历史）可免扣 30 天配额，但仍受短句频控保护
    const shouldConsumeGuestQuota =
      !isAuthenticated &&
      consumesGuestQuota(input.body, {
        sessionId: input.sessionId,
        historyLength: input.history?.length,
      });
    if (
      !isAuthenticated &&
      !shouldConsumeGuestQuota &&
      !this.rateLimit.consume(`intake:short:${input.ipKey}`, RATE_LIMITS.intakeShortPerWindow, RATE_LIMITS.windowSeconds)
    ) {
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.rateLimited,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw rateLimited();
    }

    if (shouldConsumeGuestQuota && (await this.guestQuota.isExhausted(input.anonId))) {
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.guestQuotaExceeded,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw guestQuotaExceeded();
    }

    const sourceRaw = input.source ?? 'tools-visitor';
    if (!isClueSource(sourceRaw)) {
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.validationError,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw validationError('invalid-source');
    }
    const source = sourceRaw as ClueSource;

    // 预留/释放语义：先原子扣配额；nextStep、abort 或建线索任一失败均补偿释放。
    if (shouldConsumeGuestQuota && !(await this.guestQuota.consume(input.anonId))) {
      await this.recordEvent(
        'fail',
        {
          failCode: FEATURE_FAIL_CODES.guestQuotaExceeded,
          ...(hasCorrelationProps ? { props: correlationProps } : {}),
        },
        actorType,
      );
      throw guestQuotaExceeded();
    }

    const startedAt = Date.now();
    let firstChunkMs: number | null = null;
    let streamedAnswer = '';
    const onNextStepDelta = input.onDelta
      ? (delta: string) => {
          if (delta.length > 0) {
            if (firstChunkMs === null) {
              firstChunkMs = Date.now() - startedAt;
            }
            streamedAnswer += delta;
          }
          input.onDelta!(delta);
        }
      : undefined;

    let step;
    let clue;
    try {
      if (input.signal?.aborted) {
        throw new Error('intake-aborted');
      }
      step = await this.nextStep.generate(input.body.trim(), {
        history: input.history,
        sessionId: input.sessionId,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(onNextStepDelta ? { onNextStepDelta } : {}),
        ...(input.onStatus ? { onStatus: input.onStatus } : {}),
        ...(input.onUiBlock ? { onUiBlock: input.onUiBlock } : {}),
        ...(input.onUiRetract ? { onUiRetract: input.onUiRetract } : {}),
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
      await this.releaseQuotaIfNeeded(shouldConsumeGuestQuota, input.anonId);
      if (input.signal?.aborted) {
        const elapsedMs = Date.now() - startedAt;
        await this.recordEvent(
          'fail',
          {
            failCode: 'client-abort',
            props: {
              visitId,
              clientRequestId,
              waitMs: elapsedMs,
              firstChunkMs,
              elapsedMs,
              interrupted: true,
              degradeReason: 'client-abort',
              bucketId: null,
              aiUsedFlag: false,
              model: null,
              tokensIn: 0,
              tokensOut: 0,
              citations: [],
              answer: streamedAnswer.length > 0 ? streamedAnswer : null,
            },
          },
          actorType,
        );
      }
      throw error;
    }

    await this.recordEvent(
      'success',
      {
        props: {
          clueId: clue.id,
          visitId,
          clientRequestId,
          bucketId: step.bucketId,
          aiUsedFlag: step.aiUsedFlag,
          degradeReason: step.degradeReason ?? null,
          elapsedMs: step.elapsedMs ?? (Date.now() - startedAt),
          firstChunkMs: step.firstChunkMs ?? firstChunkMs,
          model: step.model ?? null,
          tokensIn: step.tokensIn ?? 0,
          tokensOut: step.tokensOut ?? 0,
          citations: step.citations ?? [],
          answer: step.nextStep,
          interrupted: false,
        },
      },
      actorType,
    );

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
      ...(step.segments && step.segments.length > 0 ? { segments: step.segments } : {}),
      ...(step.toolTrace && step.toolTrace.length > 0 ? { toolTrace: step.toolTrace } : {}),
    };
  }

  private recordEvent(
    event: 'attempt' | 'success' | 'fail',
    extra: { failCode?: string; props?: Record<string, unknown> } = {},
    actorType: 'guest' | 'user' = 'guest',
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
}
