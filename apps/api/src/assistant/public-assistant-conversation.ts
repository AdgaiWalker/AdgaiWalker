import {
  findPlacement,
  type PublicAssistantStopStatus,
  type PublicConversationHistory,
} from '@walker/shared/assistant';
import { hashAnonId } from '../auth/anon-cookie';
import { ApiError,
  validationError } from '../common/http-error';
import type { PrismaConversationRepository,
} from '../adapters/prisma-conversation.repository';
import type { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import {
  conversationIdFor,
  findAssistantTurnMessage,
  loadAvailableSnapshot,
  MESSAGE_ID_RE,
  normalizePlacementScope,
  SCOPE_SLUG_RE,
  stableAssistantId,
} from './assistant-common';
import { resolvePublicHistoryMember } from './public-assistant-completion';
import type {
  ConversationContext,
  PublicAssistantAskInput,
  PublicAssistantGate,
} from './public-assistant-stream';

/** 统一校验已载入会话是否归属同一匿名访客、位置与内容范围。 */
export function matchesConversationOwner(
  detail: { anonId: string; placementKey: string; scopeSlug: string } | null | undefined,
  anonHash: string,
  placementKey: string,
  scopeSlug: string,
): boolean {
  return Boolean(
    detail &&
    detail.anonId === anonHash &&
    detail.placementKey === placementKey &&
    detail.scopeSlug === scopeSlug,
  );
}

/** 根据请求入参解析逻辑会话 ID；位置或范围非法时返回 null。 */
export function resolveLogicalConversationId(
  input: Pick<PublicAssistantAskInput, 'placementKey' | 'scopeSlug'>,
  anonHash: string,
): string | null {
  const { placementKey, scopeSlug } = normalizePlacementScope(input);
  if (!findPlacement(placementKey) || !SCOPE_SLUG_RE.test(scopeSlug)) return null;
  return conversationIdFor(anonHash, placementKey, scopeSlug);
}

/** 确保当前提问绑定到有效会话并落入访客/助手占位消息。 */
export async function ensureVisitorConversation(
  conversations: Pick<PrismaConversationRepository, 'detail' | 'create' | 'addVisitorMessage' | 'addAssistantMessage'>,
  input: Pick<PublicAssistantAskInput, 'placementKey' | 'scopeSlug' | 'conversationId'>,
  gate: Pick<PublicAssistantGate, 'anonHash' | 'requestKey' | 'redactedText' | 'messageId'>,
): Promise<ConversationContext | null> {
  const { placementKey, scopeSlug } = normalizePlacementScope(input);
  if (!findPlacement(placementKey) || !SCOPE_SLUG_RE.test(scopeSlug)) return null;

  try {
    let conversation: { id: string; anonId: string; placementKey: string; scopeSlug: string } | null = input.conversationId
      ? await conversations.detail(input.conversationId).catch(() => null)
      : null;
    if (conversation && !matchesConversationOwner(conversation, gate.anonHash, placementKey, scopeSlug)) {
      conversation = null;
    }
    if (!conversation) {
      const id = conversationIdFor(gate.anonHash, placementKey, scopeSlug);
      conversation = await conversations.detail(id);
      if (!conversation) {
        try {
          conversation = await conversations.create({ id, anonId: gate.anonHash, placementKey, scopeSlug });
        } catch {
          conversation = await conversations.detail(id);
        }
      }
    }
    if (!conversation || !matchesConversationOwner(conversation, gate.anonHash, placementKey, scopeSlug)) return null;

    const turnKey = `${conversation.id}\n${gate.requestKey}`;
    const turn = await conversations.addVisitorMessage({
      conversationId: conversation.id,
      turnId: stableAssistantId(gate.anonHash, turnKey, 'turn'),
      messageId: stableAssistantId(gate.anonHash, turnKey, 'visitor'),
      requestKey: gate.requestKey,
      body: gate.redactedText,
    });
    if (!turn.messages.some((message) => message.id === gate.messageId)) {
      await conversations.addAssistantMessage({ id: gate.messageId, turnId: turn.id, attemptId: null, body: '' });
    }
    return { id: conversation.id, turnId: turn.id, attemptId: null };
  } catch {
    return null;
  }
}

/** 为模型生成尝试创建 Attempt 并关联待输出助手消息。 */
export async function attachConversationAttempt(
  conversations: Pick<PrismaConversationRepository, 'addAttempt' | 'setAssistantMessage'>,
  conversation: ConversationContext | null,
  gate: Pick<PublicAssistantGate, 'attemptId' | 'messageId'>,
  agentRevisionId: string,
): Promise<ConversationContext | null> {
  if (!conversation) return null;
  try {
    await conversations.addAttempt({ id: gate.attemptId, turnId: conversation.turnId, agentRevisionId, runId: null });
    await conversations.setAssistantMessage({ id: gate.messageId, body: '', delivery: 'pending', attemptId: gate.attemptId });
    return { ...conversation, attemptId: gate.attemptId };
  } catch {
    return conversation;
  }
}

function assertValidPlacementScope(placementKey: string, scopeSlug: string): void {
  if (!findPlacement(placementKey)) throw new ApiError('placement-not-found', 404, '找不到这个访客位置');
  if (!SCOPE_SLUG_RE.test(scopeSlug)) throw validationError('assistant-scope-invalid');
}

async function loadOwnedConversation(
  conversations: Pick<PrismaConversationRepository, 'isDeleted' | 'detail'>,
  anonId: string,
  placementKey: string,
  scopeSlug: string,
) {
  const anonHash = hashAnonId(anonId);
  const conversationId = conversationIdFor(anonHash, placementKey, scopeSlug);
  if (await conversations.isDeleted(conversationId)) return null;
  const detail = await conversations.detail(conversationId);
  if (!detail || !matchesConversationOwner(detail, anonHash, placementKey, scopeSlug)) return null;
  return { anonHash, detail };
}

/** 读取访客在指定位置与内容下的可见会话历史，隐藏非当前公开成员的旧回答正文。 */
export async function loadVisitorConversationHistory(
  deps: {
    content: Pick<FsSiteContentIndex, 'loadCitableSnapshot'>;
    conversations: Pick<PrismaConversationRepository, 'isDeleted' | 'detail'>;
    defaultRunnerAvailable: boolean;
  },
  anonId: string,
  placementKey: string,
  scopeSlug: string,
): Promise<PublicConversationHistory> {
  assertValidPlacementScope(placementKey, scopeSlug);
  const empty: PublicConversationHistory = {
    conversationId: null,
    placementKey,
    scopeSlug,
    deploymentGeneration: null,
    messages: [],
  };
  const snapshot = await loadAvailableSnapshot(deps.content, placementKey, scopeSlug);
  if (!snapshot) return empty;
  const owned = await loadOwnedConversation(deps.conversations, anonId, placementKey, scopeSlug);
  if (!owned) return empty;
  const { detail } = owned;
  const messages: PublicConversationHistory['messages'] = [];
  for (const turn of detail.turns) {
    const attempts = new Map(turn.attempts.map((attempt) => [attempt.id, attempt]));
    for (const message of turn.messages) {
      if (message.role === 'visitor') {
        messages.push({
          id: message.id,
          role: 'visitor',
          text: message.body,
          delivery: message.delivery,
          createdAt: message.createdAt,
          member: null,
        });
        continue;
      }
      if (message.delivery === 'pending') continue;
      const attempt = message.attemptId ? attempts.get(message.attemptId) : null;
      const modelAttempt = attempt && attempt.state !== 'fallback';
      const member = modelAttempt
        ? resolvePublicHistoryMember(placementKey, attempt.agentRevisionId, deps.defaultRunnerAvailable)
        : null;
      if (modelAttempt && !member) {
        messages.push({
          id: message.id,
          role: 'assistant',
          text: '',
          delivery: 'unavailable',
          createdAt: message.createdAt,
          member: null,
          hidden: true,
        });
        continue;
      }
      if (message.delivery === 'unknown') {
        if (attempt?.state !== 'cancelled' || !member) continue;
        messages.push({
          id: message.id,
          role: 'assistant',
          text: message.body,
          delivery: 'partial',
          createdAt: message.createdAt,
          member,
          stopped: true,
        });
        continue;
      }
      messages.push({
        id: message.id,
        role: 'assistant',
        text: message.body,
        delivery: message.delivery,
        createdAt: message.createdAt,
        member: member ?? null,
      });
    }
  }
  return {
    conversationId: detail.id,
    placementKey,
    scopeSlug,
    deploymentGeneration: null,
    messages,
  };
}

/** 停止一条正在生成的访客助手消息，并同步收敛 Attempt 与消息投递状态。 */
export async function stopVisitorMessage(
  deps: {
    conversations: Pick<PrismaConversationRepository, 'isDeleted' | 'detail' | 'setAssistantMessage' | 'setAttemptState'>;
    abortInFlight?: (anonHash: string, messageId: string) => boolean;
  },
  anonId: string,
  placementKey: string,
  scopeSlug: string,
  messageId: string,
): Promise<PublicAssistantStopStatus> {
  assertValidPlacementScope(placementKey, scopeSlug);
  if (!MESSAGE_ID_RE.test(messageId)) throw validationError('assistant-message-id-invalid');
  const owned = await loadOwnedConversation(deps.conversations, anonId, placementKey, scopeSlug);
  if (!owned) throw new ApiError('assistant-message-not-found', 404, '找不到这条助手消息');
  const { anonHash, detail } = owned;
  const hit = findAssistantTurnMessage(detail.turns, messageId);
  if (!hit) throw new ApiError('assistant-message-not-found', 404, '找不到这条助手消息');
  const { turn, message } = hit;
  if (message.delivery === 'sent' || message.delivery === 'ack') return { state: 'SUCCEEDED', confirmed: true };

  const attempt = message.attemptId ? turn.attempts.find((item) => item.id === message.attemptId) : null;
  const aborted = deps.abortInFlight?.(anonHash, message.id) ?? false;
  if (aborted) {
    if (attempt) await deps.conversations.setAttemptState(attempt.id, 'cancelled');
    await deps.conversations.setAssistantMessage({
      id: message.id,
      body: message.body,
      delivery: 'unknown',
      ...(attempt ? { attemptId: attempt.id } : {}),
    });
    return { state: 'CANCELLED', confirmed: true };
  }

  if (attempt?.state === 'cancelled') {
    await deps.conversations.setAssistantMessage({ id: message.id, body: message.body, delivery: 'unknown', attemptId: attempt.id });
    return { state: 'CANCELLED', confirmed: true };
  }
  if (attempt?.state === 'failed') return { state: 'FAILED', confirmed: true };
  if (attempt?.state === 'unknown') return { state: 'UNKNOWN', confirmed: false };
  return { state: 'PENDING', confirmed: false };
}
