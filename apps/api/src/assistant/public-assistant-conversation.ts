import {
  findPlacement,
  placementContentAvailable,
  type PublicAssistantStopStatus,
  type PublicConversationHistory,
  } from '@walker/shared';
import { hashAnonId } from '../auth/anon-cookie';
import { ApiError,
  validationError } from '../common/http-error';
import type { StopResult } from '../execution/execution-lifecycle';
import type { PrismaConversationRepository,
} from '../adapters/prisma-conversation.repository';
import type { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { MESSAGE_ID_RE, SCOPE_SLUG_RE, stableAssistantId } from './assistant-common';
import type { PublicDeploymentHistoryAccess } from './public-assistant-default-runner';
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
  const placementKey = input.placementKey?.trim() ?? '';
  const scopeSlug = input.scopeSlug?.trim() ?? '';
  if (!findPlacement(placementKey) || !SCOPE_SLUG_RE.test(scopeSlug)) return null;
  return stableAssistantId(anonHash, `${placementKey}\n${scopeSlug}`, 'conversation');
}

/** 确保当前提问绑定到有效会话并落入访客/助手占位消息。 */
export async function ensureVisitorConversation(
  conversations: Pick<PrismaConversationRepository, 'detail' | 'create' | 'addVisitorMessage' | 'addAssistantMessage'>,
  input: Pick<PublicAssistantAskInput, 'placementKey' | 'scopeSlug' | 'conversationId'>,
  gate: Pick<PublicAssistantGate, 'anonHash' | 'requestKey' | 'redactedText' | 'messageId'>,
): Promise<ConversationContext | null> {
  const placementKey = input.placementKey?.trim() ?? '';
  const scopeSlug = input.scopeSlug?.trim() ?? '';
  if (!findPlacement(placementKey) || !SCOPE_SLUG_RE.test(scopeSlug)) return null;

  try {
    let conversation: { id: string; anonId: string; placementKey: string; scopeSlug: string } | null = input.conversationId
      ? await conversations.detail(input.conversationId).catch(() => null)
      : null;
    if (conversation && !matchesConversationOwner(conversation, gate.anonHash, placementKey, scopeSlug)) {
      conversation = null;
    }
    if (!conversation) {
      const id = stableAssistantId(gate.anonHash, `${placementKey}\n${scopeSlug}`, 'conversation');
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
  const conversationId = stableAssistantId(anonHash, `${placementKey}\n${scopeSlug}`, 'conversation');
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
    deployments: { publicHistoryMembers(placementKey: string, scopeSlug: string): Promise<PublicDeploymentHistoryAccess> };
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
  const snapshot = await deps.content.loadCitableSnapshot().catch(() => null);
  if (!snapshot || !placementContentAvailable(placementKey, scopeSlug, snapshot.entries.map((entry) => entry.slug))) {
    return empty;
  }
  const owned = await loadOwnedConversation(deps.conversations, anonId, placementKey, scopeSlug);
  if (!owned) return empty;
  const { detail } = owned;
  const access = await deps.deployments.publicHistoryMembers(placementKey, scopeSlug);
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
      const member = modelAttempt ? access.revisions.get(attempt.agentRevisionId) : null;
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
    deploymentGeneration: access.generation,
    messages,
  };
}

/** 停止一条正在生成的访客助手消息，并同步收敛 Attempt 与消息投递状态。 */
export async function stopVisitorMessage(
  deps: {
    conversations: Pick<PrismaConversationRepository, 'isDeleted' | 'detail' | 'setAssistantMessage' | 'setAttemptState'>;
    execution: { stopPublicRun(runId: string, principalId: string, placementKey: string, scopeSlug: string): Promise<StopResult> };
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
  const turn = detail.turns.find((item) => item.messages.some((message) => message.id === messageId && message.role === 'assistant'));
  const message = turn?.messages.find((item) => item.id === messageId && item.role === 'assistant');
  if (!turn || !message) throw new ApiError('assistant-message-not-found', 404, '找不到这条助手消息');
  if (message.delivery === 'sent' || message.delivery === 'ack') return { state: 'SUCCEEDED', confirmed: true };

  const attempt = message.attemptId ? turn.attempts.find((item) => item.id === message.attemptId) : null;
  if (!attempt?.runId) {
    if (attempt?.state === 'cancelled') {
      await deps.conversations.setAssistantMessage({ id: message.id, body: message.body, delivery: 'unknown', attemptId: attempt.id });
      return { state: 'CANCELLED', confirmed: true };
    }
    if (attempt?.state === 'unknown') return { state: 'UNKNOWN', confirmed: false };
    return { state: 'PENDING', confirmed: false };
  }

  const stopped = await deps.execution.stopPublicRun(attempt.runId, anonHash, placementKey, scopeSlug);
  if (stopped.outcome === 'isolated') {
    await deps.conversations.setAttemptState(attempt.id, 'unknown');
    return { state: 'UNKNOWN', confirmed: false };
  }
  const state = stopped.state;
  if (state === 'CANCELLED') {
    await deps.conversations.setAttemptState(attempt.id, 'cancelled');
    await deps.conversations.setAssistantMessage({ id: message.id, body: message.body, delivery: 'unknown', attemptId: attempt.id });
  } else if (state === 'FAILED') {
    await deps.conversations.setAttemptState(attempt.id, 'failed');
  }
  if (state === 'CANCELLED' || state === 'FAILED' || state === 'SUCCEEDED') {
    return { state, confirmed: true };
  }
  return { state: 'PENDING', confirmed: false };
}
