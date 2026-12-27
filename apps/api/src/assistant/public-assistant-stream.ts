import {
  assistantStreamEventId,
  type AssistantRunResult,
  type AssistantStreamAccepted,
  type AssistantStreamDelta,
  type AssistantStreamDone,
  type AssistantStreamError,
} from '@walker/shared/assistant';
import { ApiError } from '../common/http-error';
import type { PrismaConversationRepository,
} from '../adapters/prisma-conversation.repository';

export interface PublicAssistantAskInput {
  body: string;
  source?: string;
  anonId: string;
  ipKey: string;
  sessionId?: string | null;
  requestKey?: string | null;
  requestId?: string;
  conversationId?: string | null;
  placementKey?: string | null;
  scopeSlug?: string | null;
  memberKey?: string | null;
  deploymentGeneration?: number | null;
  signal?: AbortSignal;
}

export interface PublicAssistantAskResult {
  sessionId: string;
  answer: string;
  citations: { slug: string }[];
  aiUsedFlag: boolean;
  /** 回答没写完（模型还在生成时到了运行预算）。已经生成的部分照常交付，不换成规则文案。 */
  partial?: boolean;
  elapsedMs: number;
  requestId: string;
  messageId: string;
  attemptId: string;
  runId: string | null;
  conversationId: string | null;
  nextStep?: AssistantRunResult['nextStep'];
  quickReplies?: string[];
}

export interface PublicAssistantStreamSink {
  accepted(event: AssistantStreamAccepted): void;
  delta(event: AssistantStreamDelta): void;
  done(event: AssistantStreamDone): void;
  error(event: AssistantStreamError): void;
}

export type PublicAssistantGate = {
  actorType: 'guest' | 'user';
  anonHash: string;
  requestKey: string;
  requestId: string;
  messageId: string;
  attemptId: string;
  redactedText: string;
  duplicate: PublicAssistantAskResult | null;
};

export type ConversationContext = {
  id: string;
  turnId: string;
  attemptId: string | null;
};

export type AnswerDelivery = {
  state: { conversation: ConversationContext | null; runId: string | null; streamedText: string };
  emitDelta: (delta: string) => void;
  emitDone: (result: PublicAssistantAskResult) => void;
  emitError: (reason: 'client-abort' | 'user-stopped') => void;
  waitWrites: () => Promise<void>;
};

function tryEmit(fn: () => void): void {
  try {
    fn();
  } catch {
    /* 写入失败或接收端已断开时交付状态由 V11.b 收敛 */
  }
}

function baseFrame<S extends number, R extends string | null>(
  gate: Pick<PublicAssistantGate, 'requestId' | 'messageId' | 'attemptId'>,
  sequence: S,
  runId: R,
) {
  return {
    version: 2 as const,
    eventId: assistantStreamEventId(gate.messageId, sequence),
    requestId: gate.requestId,
    messageId: gate.messageId,
    attemptId: gate.attemptId,
    runId,
    sequence,
  };
}

/** 发出流式 accepted 起始帧；写入异常时交由后续交付状态机收敛。 */
export function emitAcceptedFrame(gate: PublicAssistantGate, stream?: PublicAssistantStreamSink): void {
  if (!stream) return;
  tryEmit(() => stream.accepted({ type: 'accepted', ...baseFrame(gate, 0, null) }));
}

/** 根据已完成的问答结果构造三段标准回放帧（accepted → delta → done）。 */
export function completedStreamFrames(
  result: PublicAssistantAskResult,
  acceptedRunId: string | null,
): {
  accepted: AssistantStreamAccepted;
  delta: AssistantStreamDelta;
  done: AssistantStreamDone;
} {
  return {
    accepted: { type: 'accepted', ...baseFrame(result, 0, acceptedRunId) },
    delta: { type: 'delta', ...baseFrame(result, 1, result.runId), delta: result.answer },
    done: { type: 'done', ...baseFrame(result, 2, result.runId), result },
  };
}

/** 将既有完成结果直接回放到并发订阅的流式接收端。 */
export function replayStreamFrames(result: PublicAssistantAskResult, stream?: PublicAssistantStreamSink): void {
  if (!stream) return;
  const frames = completedStreamFrames(result, result.runId);
  tryEmit(() => {
    stream.accepted(frames.accepted);
    stream.delta(frames.delta);
    stream.done(frames.done);
  });
}

/** 创建单次问答的流式帧分发器与增量消息落库队列（单飞最新覆盖泵，避免高并发 delta 积压）。 */
export function createAnswerDelivery(
  deps: { conversations: Pick<PrismaConversationRepository, 'setAssistantMessage'> },
  gate: PublicAssistantGate,
  stream: PublicAssistantStreamSink | undefined,
  conversation: ConversationContext | null,
): AnswerDelivery {
  const state: AnswerDelivery['state'] = { conversation, runId: null, streamedText: '' };
  let sequence = 0;
  let dirty = false;
  let inFlight: Promise<void> | null = null;
  const startPump = () => {
    if (inFlight || !dirty || !state.conversation) return;
    inFlight = (async () => {
      while (dirty && state.conversation) {
        dirty = false;
        const body = state.streamedText;
        await deps.conversations.setAssistantMessage({
          id: gate.messageId,
          body,
          delivery: 'partial',
          ...(state.conversation.attemptId ? { attemptId: state.conversation.attemptId } : {}),
        }).catch(() => {});
      }
    })().finally(() => {
      inFlight = null;
      if (dirty) startPump();
    });
  };
  return {
    state,
    emitDelta: (delta) => {
      if (!stream || !delta) return;
      state.streamedText += delta;
      sequence += 1;
      tryEmit(() => stream.delta({ type: 'delta', ...baseFrame(gate, sequence, state.runId), delta }));
      if (state.conversation) {
        dirty = true;
        startPump();
      }
    },
    emitDone: (result) => {
      if (!stream) return;
      sequence += 1;
      tryEmit(() => stream.done({ type: 'done', ...baseFrame(gate, sequence, result.runId), result }));
    },
    emitError: (reason) => {
      if (!stream) return;
      sequence += 1;
      tryEmit(() => stream.error({
        type: 'error',
        ...baseFrame(gate, sequence, state.runId),
        code: reason === 'user-stopped' ? 'user-stopped' : 'client-abort',
        message: reason === 'user-stopped' ? '回答已停止。' : '连接已断开，本次回答未确认送达。',
      }));
    },
    waitWrites: async () => {
      while (inFlight) await inFlight;
    },
  };
}

/** 幂等重复请求回放：确保绑定会话并向当前流补齐三帧。 */
export async function deliverDuplicateAnswer(
  deps: {
    conversations: Pick<PrismaConversationRepository, 'setAssistantMessage'>;
    ensureConversation: () => Promise<ConversationContext | null>;
  },
  options: {
    gate: PublicAssistantGate;
    prior: PublicAssistantAskResult;
    modelAvailable: boolean;
    stream?: PublicAssistantStreamSink;
  },
): Promise<PublicAssistantAskResult> {
  const { gate, prior, modelAvailable, stream } = options;
  const isFastPath = prior.sessionId?.startsWith('jev-fast-path-');
  if (prior.aiUsedFlag && !modelAvailable && !isFastPath) {
    throw new ApiError('placement-generation-conflict', 409, '公开成员列表已更新，请刷新后重试');
  }
  const conversation = await deps.ensureConversation();
  const result = { ...prior, conversationId: conversation?.id ?? null };
  const frames = completedStreamFrames(result, null);
  if (stream) tryEmit(() => stream.accepted(frames.accepted));
  if (conversation) {
    await deps.conversations.setAssistantMessage({
      id: gate.messageId,
      body: result.answer,
      delivery: 'pending',
      ...(conversation.attemptId ? { attemptId: conversation.attemptId } : {}),
    }).catch(() => {});
  }
  if (stream) {
    tryEmit(() => {
      stream.delta(frames.delta);
      stream.done(frames.done);
    });
  }
  return result;
}

/** 终止或断连时的部分结果收敛与流式 error 帧输出。 */
export async function deliverStoppedAnswer(
  deps: {
    conversations: Pick<PrismaConversationRepository, 'setAssistantMessage' | 'setAttemptState'>;
  },
  options: {
    gate: PublicAssistantGate;
    delivery: AnswerDelivery;
    reason: 'client-abort' | 'user-stopped';
    sessionId: string | null;
    startedAt: number;
  },
): Promise<PublicAssistantAskResult> {
  const { gate, delivery, reason, sessionId, startedAt } = options;
  await delivery.waitWrites();
  if (delivery.state.conversation) {
    const deliveryStatus = reason === 'user-stopped'
      ? 'unknown'
      : (delivery.state.streamedText ? 'partial' : 'unknown');
    await deps.conversations.setAssistantMessage({
      id: gate.messageId,
      body: delivery.state.streamedText,
      delivery: deliveryStatus,
      ...(delivery.state.conversation.attemptId ? { attemptId: delivery.state.conversation.attemptId } : {}),
    }).catch(() => {});
    if (delivery.state.conversation.attemptId) {
      await deps.conversations.setAttemptState(delivery.state.conversation.attemptId, 'cancelled').catch(() => {});
    }
  }
  delivery.emitError(reason);
  return {
    sessionId: sessionId ?? '',
    answer: delivery.state.streamedText,
    citations: [],
    aiUsedFlag: delivery.state.streamedText.length > 0,
    elapsedMs: Date.now() - startedAt,
    requestId: gate.requestId,
    messageId: gate.messageId,
    attemptId: gate.attemptId,
    runId: delivery.state.runId,
    conversationId: delivery.state.conversation?.id ?? null,
  };
}
