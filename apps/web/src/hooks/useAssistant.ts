/**
 * useAssistant — 小影编排：消息流状态 + 流式提交（SSE 逐字）+ 停止 + 多轮 sessionId（内存态）
 */
import {
  extractStreamedAnswer,
  isValidAssistantBody,
  type AssistantStreamAccepted,
  type NextStepAction,
  type PublicConversationHistory,
} from '@walker/shared/assistant';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { formatApiError } from '../api/format-api-error';
import { publicApi, type AssistantRequestContext, type AssistantResult } from '../api/public-api';
import { trackJourneyAct } from '../shared/journey-probe';
import type { JourneySurface } from '@walker/shared/ops';

export type AssistantMessage =
  | { role: 'user'; text: string; id?: string }
  | {
      role: 'assistant';
      text: string;
      citations: string[];
      aiUsedFlag: boolean;
      member?: { name: string; revision: number } | null;
      delivery?: string;
      hidden?: boolean;
      id?: string;
      restored?: boolean;
      stopped?: boolean;
      partial?: boolean;
      nextStep?: NextStepAction | null;
      quickReplies?: string[];
    };

type AssistantTurnMessage = Extract<AssistantMessage, { role: 'assistant' }>;
type AssistantContext = Pick<AssistantRequestContext, 'placementKey' | 'scopeSlug' | 'memberKey' | 'deploymentGeneration'> & {
  member?: { name: string; revision: number } | null;
};
type SetMessages = Dispatch<SetStateAction<AssistantMessage[]>>;

function resolveAssistantSurface(context?: AssistantContext): JourneySurface {
  return context?.placementKey === 'site-search' ? 'omnibar' : 'article';
}

function updateLastAssistant(
  prev: AssistantMessage[],
  patch: (message: AssistantTurnMessage) => AssistantTurnMessage,
): AssistantMessage[] {
  const last = prev[prev.length - 1];
  if (!last || last.role !== 'assistant') return prev;
  return [...prev.slice(0, -1), patch(last)];
}

function createDeltaHandler(setMessages: SetMessages): (delta: string) => void {
  let buffer = '';
  return (delta) => {
    buffer += delta;
    const text = extractStreamedAnswer(buffer) || buffer;
    setMessages((prev) => updateLastAssistant(prev, (last) => ({ ...last, text })));
  };
}

function createAcceptedHandler(options: {
  context?: AssistantContext;
  hadMessages: boolean;
  setMessages: SetMessages;
  setActiveMessageId: Dispatch<SetStateAction<string | null>>;
}): (event: AssistantStreamAccepted) => void {
  const { context, hadMessages, setMessages, setActiveMessageId } = options;
  return (event) => {
    setActiveMessageId(event.messageId);
    setMessages((prev) => updateLastAssistant(prev, (last) => ({ ...last, id: event.messageId })));
    if (context?.placementKey && context.scopeSlug) {
      void publicApi.assistantInteraction({
        schemaVersion: 1,
        eventId: globalThis.crypto.randomUUID(),
        event: hadMessages ? 'follow-up' : 'send',
        placementKey: context.placementKey,
        scopeSlug: context.scopeSlug,
        messageId: event.messageId,
        occurredAt: new Date().toISOString(),
        ...(context.memberKey ? { memberKey: context.memberKey } : {}),
      }).catch(() => undefined);
    }
  };
}

export function useAssistant(context?: AssistantContext) {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [stopPending, setStopPending] = useState(false);
  const messagesLengthRef = useRef(0);
  messagesLengthRef.current = messages.length;
  const sessionIdRef = useRef<string | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const sendingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const activeRequestKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sendingRef.current = false;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  const patchLastAssistant = (patch: (m: AssistantTurnMessage) => AssistantTurnMessage) =>
    setMessages((prev) => updateLastAssistant(prev, patch));

  const patchAssistantById = useCallback((
    messageId: string,
    patch: (message: AssistantTurnMessage) => AssistantTurnMessage,
  ) => setMessages((prev) => prev.map((m) => (m.role === 'assistant' && m.id === messageId ? patch(m) : m))), []);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!isValidAssistantBody(text) || sendingRef.current) return;
    sendingRef.current = true;
    const seq = ++requestSeqRef.current;
    const isCurrent = () => mountedRef.current && requestSeqRef.current === seq;
    const hadMessages = messagesLengthRef.current > 0;
    setLoading(true);
    setStreaming(true);
    setError(null);
    setActiveMessageId(null);
    setStopPending(false);
    const member = context?.member ?? null;
    const requestKey = globalThis.crypto.randomUUID();
    const surface = resolveAssistantSurface(context);
    const slug = surface === 'article' ? context?.scopeSlug : undefined;
    activeRequestKeyRef.current = requestKey;
    let firstChunkTracked = false;
    trackJourneyAct('ask_send', {
      surface,
      clientRequestId: requestKey,
      ...(slug ? { slug } : {}),
    });
    setMessages((prev) => [
      ...prev,
      { role: 'user', text },
      { role: 'assistant', text: '', citations: [], aiUsedFlag: false, member },
    ]);
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const onDelta = createDeltaHandler(setMessages);
    const onAccepted = createAcceptedHandler({ context, hadMessages, setMessages, setActiveMessageId });
    try {
      const done: AssistantResult = await publicApi.assistantStream({
        body: text,
        sessionId: sessionIdRef.current,
        source: 'assistant-stream',
        onText: (delta) => {
          if (!isCurrent()) return;
          if (delta.length > 0 && !firstChunkTracked) {
            firstChunkTracked = true;
            trackJourneyAct('ask_first_chunk', {
              surface,
              clientRequestId: requestKey,
              ...(slug ? { slug } : {}),
            });
          }
          onDelta(delta);
        },
        onAccepted: (event) => { if (isCurrent()) onAccepted(event); },
        context: {
          placementKey: context?.placementKey,
          scopeSlug: context?.scopeSlug,
          memberKey: context?.memberKey,
          deploymentGeneration: context?.deploymentGeneration,
          conversationId: conversationIdRef.current,
          requestKey,
        },
        signal: ac.signal,
      });
      if (!isCurrent()) return;
      sessionIdRef.current = done.sessionId;
      conversationIdRef.current = done.conversationId;
      patchLastAssistant((last) => ({
        role: 'assistant',
        text: done.answer,
        citations: done.citations.map((c) => c.slug),
        aiUsedFlag: done.aiUsedFlag,
        member: done.aiUsedFlag ? member : null,
        delivery: 'sent',
        id: done.messageId,
        ...(done.partial ? { partial: true } : {}),
        nextStep: done.nextStep,
        quickReplies: done.quickReplies,
        hidden: last.hidden,
      }));
    } catch (e) {
      if (!isCurrent()) return;
      const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : null;
      if (code === 'user-stopped') {
        patchLastAssistant((m) => ({ ...m, stopped: true, delivery: 'partial' }));
      } else if (ac.signal.aborted) {
        patchLastAssistant((m) => ({ ...m, stopped: true, aiUsedFlag: m.text.length > 0 }));
      } else {
        setError(formatApiError(e));
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          return last?.role === 'assistant' && !last.text ? prev.slice(0, -1) : prev;
        });
      }
    } finally {
      if (requestSeqRef.current === seq) {
        sendingRef.current = false;
        abortRef.current = null;
        if (activeRequestKeyRef.current === requestKey) {
          activeRequestKeyRef.current = null;
        }
        if (mountedRef.current) {
          setLoading(false);
          setStreaming(false);
        }
      }
    }
  }, [context]);

  const stop = useCallback(async () => {
    const surface = resolveAssistantSurface(context);
    const slug = surface === 'article' ? context?.scopeSlug : undefined;
    if (!context?.placementKey || !context.scopeSlug) {
      if (sendingRef.current) {
        trackJourneyAct('ask_stop', {
          surface,
          ...(activeRequestKeyRef.current ? { clientRequestId: activeRequestKeyRef.current } : {}),
          ...(slug ? { slug } : {}),
        });
      }
      abortRef.current?.abort();
      return;
    }
    if (!activeMessageId || stopPending) return;
    trackJourneyAct('ask_stop', {
      surface,
      ...(activeRequestKeyRef.current ? { clientRequestId: activeRequestKeyRef.current } : {}),
      ...(slug ? { slug } : {}),
    });
    const stopSeq = requestSeqRef.current;
    setStopPending(true);
    try {
      const deadline = Date.now() + 10_000;
      let status = await publicApi.stopAssistant(context.placementKey, context.scopeSlug, activeMessageId);
      while (mountedRef.current && requestSeqRef.current === stopSeq && !status.confirmed && status.state === 'PENDING' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!mountedRef.current || requestSeqRef.current !== stopSeq) return;
        status = await publicApi.stopAssistant(context.placementKey, context.scopeSlug, activeMessageId);
      }
      if (!mountedRef.current || requestSeqRef.current !== stopSeq) return;
      if (status.state === 'CANCELLED' && status.confirmed) {
        patchAssistantById(activeMessageId, (m) => ({ ...m, stopped: true, delivery: 'partial' }));
        abortRef.current?.abort();
      } else if (status.state === 'UNKNOWN') {
        setError('系统尚未确认运行已停止，当前仍在隔离核对。');
      } else if (status.state === 'PENDING') {
        setError('仍在等待运行状态确认；系统尚未报告已停止。');
      } else if (status.state === 'FAILED') {
        setError('运行已结束，但不是用户取消。');
      }
    } catch {
      if (mountedRef.current && requestSeqRef.current === stopSeq) {
        setError('无法确认助手是否停止；页面断开不会当作已停止。');
      }
    } finally {
      if (mountedRef.current) setStopPending(false);
    }
  }, [activeMessageId, context, stopPending, patchAssistantById]);

  const restoreHistory = useCallback((history: PublicConversationHistory) => {
    conversationIdRef.current = history.conversationId;
    sessionIdRef.current = null;
    setMessages(history.messages.map((m): AssistantMessage => m.role === 'visitor'
      ? { role: 'user', id: m.id, text: m.text }
      : {
          role: 'assistant',
          id: m.id,
          text: m.text,
          citations: [],
          aiUsedFlag: m.member !== null,
          member: m.member,
          delivery: m.delivery,
          hidden: m.hidden,
          stopped: m.stopped,
          restored: true,
        }));
    setError(null);
  }, []);

  const reset = useCallback(() => {
    requestSeqRef.current += 1;
    sendingRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    sessionIdRef.current = null;
    conversationIdRef.current = null;
    setActiveMessageId(null);
    setLoading(false);
    setStreaming(false);
    setStopPending(false);
    setMessages([]);
    setError(null);
  }, []);

  return { messages, loading, streaming, error, activeMessageId, stopPending, send, stop, reset, restoreHistory };
}
