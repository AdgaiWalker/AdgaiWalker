import {
  supportsDefaultPublicRunner,
  type AssistantRunResult,
} from '@walker/shared';
import { newId } from '../common/ids';
import type { AssistantCitableEntry, AssistantRunnerPort } from '../ports/assistant-runner.port';
import type { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import type { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { todayCN } from './assistant-common';
import type {
  ConversationContext,
  PublicAssistantAskInput,
  PublicAssistantAskResult,
  PublicAssistantGate,
} from './public-assistant-stream';

export const DEFAULT_WIKI_ASSISTANT = {
  key: 'default-wiki-assistant',
  agentRevisionId: 'default-wiki-assistant',
  name: '站内助手',
  revision: 1,
  isDefault: true,
} as const;

export function resolvePublicHistoryMember(
  placementKey: string,
  agentRevisionId: string,
  defaultRunnerAvailable: boolean,
): { name: string; revision: number } | null {
  if (!defaultRunnerAvailable || !supportsDefaultPublicRunner(placementKey)) return null;
  if (agentRevisionId !== DEFAULT_WIKI_ASSISTANT.agentRevisionId) return null;
  return { name: DEFAULT_WIKI_ASSISTANT.name, revision: DEFAULT_WIKI_ASSISTANT.revision };
}

/** 执行免 Deployment 的文章页与全站检索默认助手调用（聚焦当前文章、复用快照条目、过滤可引用 slug）。 */
export async function invokeDefaultPostAssistant(options: {
  runner: AssistantRunnerPort;
  sessionId: string | null;
  scopeSlug: string;
  entries: readonly AssistantCitableEntry[];
  citableSlugs: ReadonlySet<string>;
  redactedText: string;
  visitorKey: string;
  signal?: AbortSignal;
  emitDelta: (delta: string) => void;
}): Promise<{ result: AssistantRunResult; emittedDelta: boolean; startedAt: number }> {
  const { runner, sessionId, scopeSlug, entries, citableSlugs, redactedText, visitorKey, signal, emitDelta } = options;
  const currentEntry = entries.find((item) => item.slug === scopeSlug);
  const text =
    sessionId || scopeSlug === 'site-public'
      ? redactedText
      : `当前文章：${currentEntry ? `${currentEntry.title}（${currentEntry.slug}）` : scopeSlug}\n访客问题：${redactedText}`;
  const runnerInput = {
    sessionId,
    text,
    visitorKey,
    citableEntries: entries,
    ...(signal ? { signal } : {}),
  };
  const startedAt = Date.now();
  let emittedDelta = false;
  const raw = runner.askStream
    ? await runner.askStream(runnerInput, (delta) => {
      if (!delta) return;
      emittedDelta = true;
      emitDelta(delta);
    })
    : await runner.ask(runnerInput);
  const seen = new Set<string>();
  const citations = raw.citations.filter((c) => citableSlugs.has(c.slug) && !seen.has(c.slug) && (seen.add(c.slug), true));
  return {
    emittedDelta,
    startedAt,
    result: { ...raw, citations, elapsedMs: raw.elapsedMs || Date.now() - startedAt },
  };
}

/** 完成一次问答的结果落库、会话记录与指标打点，并组装前端响应对象。 */
export async function finishPublicAssistantRun(
  deps: {
    conversations: Pick<PrismaConversationRepository, 'setAssistantMessage' | 'setAttemptState'>;
    repo: Pick<PrismaAssistantRepository, 'upsertSession' | 'saveRun' | 'addTokens'>;
    waitPersistence: (work: Promise<unknown>) => Promise<void>;
    safeEvent: (input: {
      featureKey: string;
      event: 'expose' | 'attempt' | 'success' | 'fail';
      actorType: 'guest' | 'user' | 'owner';
      failCode?: string | null;
      props?: Record<string, unknown> | null;
      conversationId?: string | null;
    }) => Promise<void> | void;
    resolvedConversationId: string | null;
  },
  options: {
    input: PublicAssistantAskInput;
    gate: PublicAssistantGate;
    result: AssistantRunResult;
    agentRevisionId?: string;
    runId: string | null;
    conversation: ConversationContext | null;
  },
): Promise<PublicAssistantAskResult> {
  const { input, gate, result, agentRevisionId, runId, conversation } = options;
  await deps.waitPersistence((async () => {
    if (conversation) {
      await deps.conversations.setAssistantMessage({
        id: gate.messageId,
        body: result.answer,
        delivery: 'pending',
        ...(conversation.attemptId ? { attemptId: conversation.attemptId } : {}),
      });
      if (conversation.attemptId) {
        await deps.conversations.setAttemptState(conversation.attemptId, result.aiUsedFlag ? 'generated' : 'fallback');
      }
    }
    await deps.repo.upsertSession({
      id: newId(),
      anonId: gate.anonHash,
      sessionId: result.sessionId,
      runner: result.aiUsedFlag ? 'harness' : 'rule',
      agentRevisionId: result.aiUsedFlag ? agentRevisionId ?? null : null,
      conversationId: deps.resolvedConversationId,
    });
    await deps.repo.saveRun({
      id: newId(),
      sessionId: result.sessionId,
      question: gate.redactedText,
      answer: result.answer,
      citations: JSON.stringify(result.citations.map((citation) => citation.slug)),
      aiUsedFlag: result.aiUsedFlag,
      elapsedMs: result.elapsedMs,
      traceId: null,
      source: input.source ?? 'assistant-panel',
      anonIdHash: gate.anonHash,
      requestKey: gate.requestKey,
      tokensIn: result.usage?.inputTokens ?? 0,
      tokensOut: result.usage?.outputTokens ?? 0,
      cacheReadTokens: result.usage?.cacheReadTokens ?? 0,
      firstChunkMs: result.firstChunkMs ?? null,
      queueWaitMs: result.queueWaitMs ?? null,
      degradeReason: result.degradeReason ?? null,
      conversationId: deps.resolvedConversationId,
    });
    if (result.usage) {
      await deps.repo.addTokens(todayCN(), { tokensIn: result.usage.inputTokens, tokensOut: result.usage.outputTokens });
    }
  })());
  void deps.safeEvent({
    featureKey: 'assistant.ask',
    event: 'success',
    actorType: gate.actorType,
    conversationId: deps.resolvedConversationId,
    props: { aiUsedFlag: result.aiUsedFlag, citations: result.citations.length, elapsedMs: result.elapsedMs },
  });
  return {
    sessionId: result.sessionId,
    answer: result.answer,
    citations: result.citations,
    aiUsedFlag: result.aiUsedFlag,
    ...(result.partial ? { partial: true } : {}),
    elapsedMs: result.elapsedMs,
    requestId: gate.requestId,
    messageId: gate.messageId,
    attemptId: gate.attemptId,
    runId,
    conversationId: conversation?.id ?? null,
    nextStep: result.nextStep ?? null,
    quickReplies: result.quickReplies,
  };
}
