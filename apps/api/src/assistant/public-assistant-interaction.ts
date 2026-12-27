import {
  isValidAssistantBody,
  parseAssistantInteraction,
  type PublicPlacementManifest,
} from '@walker/shared/assistant';
import { redactSensitiveText } from '@walker/shared/guards';
import {
  ASSISTANT_INTERACTION_FEATURE_KEY,
  FEATURE_FAIL_CODES,
  RATE_LIMITS,
} from '@walker/shared/ops';
import { randomUUID } from 'node:crypto';
import { hashAnonId } from '../auth/anon-cookie';
import { sha256Hex } from '../common/crypto';
import { ApiError,
  rateLimited,
  validationError } from '../common/http-error';
import { newId } from '../common/ids';
import type { AssistantEventRecorder,
} from './assistant-event-recorder.service';
import type { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import type { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import type { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import type { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import {
  buildAskCompositeKey,
  conversationIdFor,
  findAssistantTurnMessage,
  loadAvailableSnapshot,
  REQUEST_KEY_RE,
  stableAssistantId,
} from './assistant-common';
import { resolvePublicHistoryMember } from './public-assistant-completion';
import {
  matchesConversationOwner,
  resolveLogicalConversationId,
} from './public-assistant-conversation';
import type {
  PublicAssistantAskInput,
  PublicAssistantGate,
} from './public-assistant-stream';

/** 校验并记录访客助手互动事件（引用点击、成员切换、反馈等）。 */
export async function recordVisitorInteraction(
  deps: {
    rateLimit: Pick<InMemoryRateLimiter, 'consume'>;
    content: Pick<FsSiteContentIndex, 'loadCitableSnapshot'>;
    conversations: Pick<PrismaConversationRepository, 'isDeleted' | 'detail'>;
    defaultRunnerAvailable: boolean;
    repo: Pick<PrismaAssistantRepository, 'findRunByRequest'>;
    events: Pick<AssistantEventRecorder, 'record'>;
    placementManifest: (placementKey: string, scopeSlug: string) => Promise<PublicPlacementManifest>;
    waitOptional: <T>(work: Promise<T>, fallback: T) => Promise<T>;
  },
  anonId: string,
  ipKey: string,
  raw: unknown,
) {
  const input = parseAssistantInteraction(raw);
  if (!input) throw validationError('assistant-event-invalid');
  const anonHash = hashAnonId(anonId);
  if (!deps.rateLimit.consume(`assistant:events:ip:${ipKey}`, RATE_LIMITS.assistantInteractionPerWindow, RATE_LIMITS.windowSeconds) ||
      !deps.rateLimit.consume(`assistant:events:anon:${anonHash}`, RATE_LIMITS.assistantInteractionPerWindow, RATE_LIMITS.windowSeconds)) {
    throw rateLimited();
  }

  const snapshot = await loadAvailableSnapshot(deps.content, input.placementKey, input.scopeSlug);
  if (!snapshot) {
    throw new ApiError('content-not-citable', 404, '位置当前没有可引用的公开内容');
  }
  if (input.targetSlug && !snapshot.entries.some((entry) => entry.slug === input.targetSlug)) {
    throw validationError('assistant-event-target-invalid');
  }

  let member: { name: string; revision: number } | null = null;
  if (input.memberKey) {
    const manifest = await deps.waitOptional(deps.placementManifest(input.placementKey, input.scopeSlug), null);
    if (!manifest) throw new ApiError('assistant-event-member-invalid', 404, '找不到当前公开成员');
    member = manifest.members.find((candidate) => candidate.key === input.memberKey) ?? null;
    if (!manifest.available || !manifest.aiEnabled || !member) {
      throw new ApiError('assistant-event-member-invalid', 404, '找不到当前公开成员');
    }
  }
  if (input.event === 'member-switch' && !member) {
    throw new ApiError('assistant-event-member-invalid', 404, '找不到当前公开成员');
  }

  const conversationId = conversationIdFor(anonHash, input.placementKey, input.scopeSlug);
  if (await deps.conversations.isDeleted(conversationId)) {
    throw new ApiError('conversation-deleted', 410, '会话已删除');
  }
  const detail = await deps.waitOptional(deps.conversations.detail(conversationId), null);
  const conversation = detail && matchesConversationOwner(detail, anonHash, input.placementKey, input.scopeSlug)
    ? detail
    : null;
  if (input.messageId) {
    const hit = conversation ? findAssistantTurnMessage(conversation.turns, input.messageId) : null;
    const pendingSend = input.event === 'send' || input.event === 'follow-up';
    if (!hit || !(hit.message.delivery === 'sent' || hit.message.delivery === 'ack' || hit.message.delivery === 'partial' || (pendingSend && hit.message.delivery === 'pending'))) {
      throw new ApiError('assistant-message-not-found', 404, '找不到这条助手消息');
    }
    const { turn, message } = hit;
    const attempt = message.attemptId ? turn.attempts.find((candidate) => candidate.id === message.attemptId) : null;
    if (attempt && attempt.state !== 'fallback') {
      if (!resolvePublicHistoryMember(input.placementKey, attempt.agentRevisionId, deps.defaultRunnerAvailable)) {
        throw new ApiError('assistant-message-not-found', 404, '找不到这条助手消息');
      }
    }
    if (input.event === 'citation-click') {
      const run = await deps.waitOptional(deps.repo.findRunByRequest(anonHash, turn.requestKey), null);
      if (!run?.aiUsedFlag || !run.citations.includes(input.targetSlug!)) {
        throw new ApiError('assistant-event-target-invalid', 404, '找不到这条已展示的引用');
      }
    }
  }

  const props = {
    placementKey: input.placementKey,
    scopeSlug: input.scopeSlug,
    ...(member ? { member: { name: member.name, revision: member.revision } } : {}),
    ...(input.messageId ? { messageId: input.messageId } : {}),
    ...(input.targetSlug ? { targetSlug: input.targetSlug } : {}),
    ...(input.feedback ? { feedback: input.feedback } : {}),
    ...(input.occurredAt ? { clientOccurredAt: input.occurredAt } : {}),
  };
  const outcome = await deps.events.record({
    id: newId(),
    eventId: input.eventId,
    featureKey: ASSISTANT_INTERACTION_FEATURE_KEY,
    event: input.event,
    actorType: 'visitor',
    failCode: null,
    conversationId: conversation?.id ?? null,
    props,
  });
  return { recorded: outcome.recorded, duplicate: outcome.duplicate };
}

/** 访客提问前置门禁：限流、输入长度校验、软删会话拦截、幂等键与历史 Run 重放检测。 */
export async function preflightVisitorAsk(
  deps: {
    rateLimit: Pick<InMemoryRateLimiter, 'consume'>;
    conversations: Pick<PrismaConversationRepository, 'isDeleted'>;
    repo: Pick<PrismaAssistantRepository, 'findRunByRequest'>;
    safeEvent: (input: {
      featureKey: string;
      event: 'expose' | 'attempt' | 'success' | 'fail';
      actorType: 'guest' | 'user' | 'owner';
      failCode?: string | null;
      conversationId?: string | null;
    }) => void;
    waitOptional: <T>(work: Promise<T>, fallback: T) => Promise<T>;
  },
  input: PublicAssistantAskInput,
): Promise<PublicAssistantGate> {
  const actorType: PublicAssistantGate['actorType'] = 'guest';
  const anonHash = hashAnonId(input.anonId);
  const conversationId = resolveLogicalConversationId(input, anonHash);
  deps.safeEvent({ featureKey: 'assistant.ask', event: 'attempt', actorType, conversationId });
  if (!deps.rateLimit.consume(`assistant:${input.ipKey}`, RATE_LIMITS.guestPerWindow, RATE_LIMITS.windowSeconds) ||
      !deps.rateLimit.consume(`assistant:anon:${anonHash}`, RATE_LIMITS.assistantAnonPerWindow, RATE_LIMITS.windowSeconds)) {
    deps.safeEvent({ featureKey: 'assistant.ask', event: 'fail', actorType, failCode: FEATURE_FAIL_CODES.rateLimited, conversationId });
    throw rateLimited();
  }
  if (!isValidAssistantBody(input.body)) throw validationError('assistant-body-too-short');
  if (conversationId && await deps.conversations.isDeleted(conversationId)) {
    throw new ApiError('conversation-deleted', 410, '会话已删除');
  }

  const requestIdentity = input.requestKey ?? input.requestId ?? randomUUID();
  const requestId = input.requestId ?? requestIdentity;
  const requestKey = sha256Hex(buildAskCompositeKey(anonHash, requestIdentity, input));
  const messageId = stableAssistantId(anonHash, requestKey, 'message');
  const attemptId = stableAssistantId(anonHash, requestKey, 'attempt');
  if (input.requestKey !== undefined && input.requestKey !== null && !REQUEST_KEY_RE.test(input.requestKey)) {
    throw validationError('request-key-invalid');
  }
  if (input.requestKey) {
    const prior = await deps.waitOptional(deps.repo.findRunByRequest(anonHash, requestKey), null);
    if (prior) {
      return {
        actorType, anonHash, requestKey, requestId, messageId, attemptId,
        redactedText: prior.question,
        duplicate: {
          sessionId: prior.sessionId, answer: prior.answer,
          citations: prior.citations.map((slug) => ({ slug })), aiUsedFlag: prior.aiUsedFlag,
          elapsedMs: 0, requestId, messageId, attemptId, runId: null, conversationId: null,
        },
      };
    }
  }
  return {
    actorType, anonHash, requestKey, requestId, messageId, attemptId,
    redactedText: redactSensitiveText(input.body.trim()).text, duplicate: null,
  };
}
