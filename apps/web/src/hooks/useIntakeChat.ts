/**
 * useIntakeChat — 「问」的对话编排：流式提交 `/intake/stream`、可随时收回、AI 异常时无声接管。
 */
import { isValidClueBody } from '@walker/shared/assistant';
import type { SiteLocale } from '@walker/shared/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api/http';
import { publicApi, type IntakeResult } from '../api/public-api';
import type { TurnstileWidgetStatus } from '../components/ui/intake/TurnstileWidget';
import { getJourneyVisitId, trackJourneyAct } from '../shared/journey-probe';
import { resolveSearchBackend } from '../shared/search-backend';
import {
  buildLocalIntakeFallback,
  clearStoredIntakeChat,
  loadStoredSessionId,
  loadStoredTurns,
  saveStoredSessionId,
  saveStoredTurns,
  type IntakeChatTurn,
  type IntakeRelatedPost,
} from './intake-chat-storage';

export type { IntakeChatTurn, IntakeRelatedPost };

function extractIntakeErrorCode(err: unknown): string {
  if (err instanceof ApiError) return err.code;
  if (err instanceof DOMException && err.name === 'AbortError') return 'client-abort';
  return 'request-failed';
}

function buildDegradedNotice(reason: string | null | undefined, locale: SiteLocale): string | null {
  if (reason === 'scope-blocked') return null;
  if (locale === 'en') {
    if (reason === 'budget-exceeded') return 'Daily free AI quota reached — showing local rule guidance';
    if (reason === 'ai-disabled') return 'Site AI is currently off — showing local rule guidance';
    if (reason === 'timeout') return 'AI timed out — showing local rule guidance';
    return 'AI is temporarily unavailable — showing local rule guidance';
  }
  if (reason === 'budget-exceeded') return '今日站内 AI 免费额度已用完，以下为本地检索参考';
  if (reason === 'ai-disabled') return '站内 AI 当前未开启，以下为本地规则参考';
  if (reason === 'timeout') return 'AI 思考超时，以下为本地规则参考';
  return 'AI 暂不可用，以下为本地规则参考';
}

export function useIntakeChat(locale: SiteLocale = 'zh-CN') {
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<IntakeChatTurn[]>(() => loadStoredTurns());
  const [sessionId, setSessionId] = useState<string | null>(() => loadStoredSessionId());
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const turnsRef = useRef<IntakeChatTurn[]>(turns);
  turnsRef.current = turns;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const turnstileSiteKeyRef = useRef<string | null>(turnstileSiteKey);
  turnstileSiteKeyRef.current = turnstileSiteKey;
  const turnstileTokenRef = useRef<string | null>(turnstileToken);
  turnstileTokenRef.current = turnstileToken;
  const turnstileStatusRef = useRef<'idle' | TurnstileWidgetStatus>('idle');
  const turnstileWaitersRef = useRef<Array<(token: string | null) => void>>([]);
  const verifyingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<{ id: string; body: string; clientRequestId: string } | null>(null);
  const mountedRef = useRef(true);

  const flushTurnstileWaiters = useCallback((token: string | null) => {
    const waiters = turnstileWaitersRef.current.splice(0);
    for (const resolve of waiters) resolve(token);
  }, []);

  const onTurnstileToken = useCallback(
    (token: string | null) => {
      turnstileTokenRef.current = token;
      setTurnstileToken(token);
      if (token) {
        setVerifyNotice(null);
        flushTurnstileWaiters(token);
      }
    },
    [flushTurnstileWaiters],
  );

  const onTurnstileStatusChange = useCallback(
    (status: TurnstileWidgetStatus) => {
      turnstileStatusRef.current = status;
      if (status === 'error') {
        flushTurnstileWaiters(null);
      }
    },
    [flushTurnstileWaiters],
  );

  const waitForTurnstileToken = useCallback((timeoutMs = 8_000): Promise<string | null> => {
    if (!turnstileSiteKeyRef.current) return Promise.resolve(null);
    if (turnstileTokenRef.current) return Promise.resolve(turnstileTokenRef.current);
    if (turnstileStatusRef.current === 'error') {
      turnstileStatusRef.current = 'loading';
      setTurnstileResetNonce((n) => n + 1);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (tok: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const idx = turnstileWaitersRef.current.indexOf(done);
        if (idx >= 0) turnstileWaitersRef.current.splice(idx, 1);
        resolve(tok);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      turnstileWaitersRef.current.push(done);
    });
  }, []);

  const retryTurnstile = useCallback(() => {
    setVerifyNotice(null);
    turnstileTokenRef.current = null;
    turnstileStatusRef.current = 'loading';
    setTurnstileToken(null);
    setTurnstileResetNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    saveStoredTurns(turns);
  }, [turns]);

  useEffect(() => {
    let active = true;
    void publicApi
      .intakeConfig?.()
      ?.then((cfg) => {
        if (!active || !cfg) return;
        setTurnstileSiteKey(cfg.turnstileSiteKey ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const draftOk = useMemo(() => isValidClueBody(draft), [draft]);

  const abortInFlight = useCallback((userInitiated: boolean) => {
    requestSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const pending = inFlightRef.current;
    if (pending) {
      inFlightRef.current = null;
      if (userInitiated) {
        trackJourneyAct('ask_stop', {
          surface: 'tools',
          clientRequestId: pending.clientRequestId,
        });
      }
      setLoading(false);
      setTurns((prev) => prev.filter((turn) => turn.id !== pending.id));
      setDraft((current) => (current.trim() ? current : pending.body));
    }
  }, []);

  const stop = useCallback(() => {
    abortInFlight(true);
  }, [abortInFlight]);

  const send = useCallback(
    async (text?: string) => {
      const raw = (text ?? draft).trim();
      if (!isValidClueBody(raw) || inFlightRef.current || verifyingRef.current) return;

      let usedToken: string | null = null;
      if (turnstileSiteKeyRef.current) {
        usedToken = turnstileTokenRef.current;
        if (!usedToken) {
          verifyingRef.current = true;
          setVerifying(true);
          setVerifyNotice(null);
          try {
            usedToken = await waitForTurnstileToken(8_000);
          } finally {
            verifyingRef.current = false;
            if (mountedRef.current) setVerifying(false);
          }
          if (!mountedRef.current) return;
          if (!usedToken) {
            setDraft((current) => (current.trim() ? current : raw));
            setVerifyNotice(
              locale === 'en'
                ? 'Security check is not ready yet — please retry verification.'
                : '安全验证尚未就绪（可能受网络或浏览器拦截影响），请稍等或点重试验证。',
            );
            return;
          }
        }
      }

      const seq = ++requestSeqRef.current;
      const id = `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const clientRequestId =
        typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];
      for (const turn of turnsRef.current) {
        if (turn.body) history.push({ role: 'user', text: turn.body });
        if (turn.answer?.nextStep) history.push({ role: 'assistant', text: turn.answer.nextStep });
      }
      const trimmedHistory = history.slice(-6);

      setDraft('');
      setVerifyNotice(null);
      setTurns((prev) => [...prev, { id, body: raw, answer: null, error: null }]);

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = { id, body: raw, clientRequestId };
      setLoading(true);
      let firstChunkTracked = false;
      trackJourneyAct('ask_send', { surface: 'tools', clientRequestId });
      let result: IntakeResult | undefined;
      let errorCode: string | undefined;

      try {
        try {
          result = await publicApi.intakeStream({
            body: raw,
            source: 'tools-visitor',
            history: trimmedHistory,
            sessionId: sessionIdRef.current,
            visitId: getJourneyVisitId(),
            clientRequestId,
            turnstileToken: usedToken,
            signal: controller.signal,
            onStatus: (statusText) => {
              if (!statusText || !mountedRef.current || requestSeqRef.current !== seq) return;
              setTurns((prev) =>
                prev.map((turn) => (turn.id === id ? { ...turn, statusText } : turn)),
              );
            },
            onUiBlock: (block) => {
              if (!mountedRef.current || requestSeqRef.current !== seq) return;
              setTurns((prev) =>
                prev.map((turn) => {
                  if (turn.id !== id) return turn;
                  const segs = [...(turn.streamingSegments ?? [])];
                  if (segs.some((s) => s.type === 'ui' && s.block.id === block.id)) return turn;
                  segs.push({ type: 'ui', block });
                  return { ...turn, statusText: null, streamingSegments: segs };
                }),
              );
            },
            onDelta: (delta) => {
              if (!delta || !mountedRef.current || requestSeqRef.current !== seq) return;
              if (!firstChunkTracked) {
                firstChunkTracked = true;
                trackJourneyAct('ask_first_chunk', { surface: 'tools', clientRequestId });
              }
              setTurns((prev) =>
                prev.map((turn) => {
                  if (turn.id !== id) return turn;
                  const segs = [...(turn.streamingSegments ?? [])];
                  const last = segs[segs.length - 1];
                  if (last && last.type === 'markdown') {
                    segs[segs.length - 1] = { type: 'markdown', text: `${last.text}${delta}` };
                  } else {
                    segs.push({ type: 'markdown', text: delta });
                  }
                  return {
                    ...turn,
                    statusText: null,
                    streamingText: `${turn.streamingText ?? ''}${delta}`,
                    streamingSegments: segs,
                  };
                }),
              );
            },
          });
        } catch (err) {
          errorCode = extractIntakeErrorCode(err);
        } finally {
          if (mountedRef.current && requestSeqRef.current === seq) {
            setLoading(false);
          }
          if (mountedRef.current && usedToken) {
            turnstileTokenRef.current = null;
            setTurnstileToken(null);
            setTurnstileResetNonce((n) => n + 1);
          }
        }

        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        if (inFlightRef.current?.id === id) inFlightRef.current = null;

        if (
          controller.signal.aborted ||
          errorCode === 'client-abort' ||
          errorCode === 'clue-body-too-short' ||
          errorCode === 'clue-body-too-long' ||
          errorCode === 'validation-error' ||
          errorCode === 'turnstile-failed' ||
          errorCode === 'origin-required'
        ) {
          setTurns((prev) => prev.filter((turn) => turn.id !== id));
          setDraft((current) => (current.trim() ? current : raw));
          if (errorCode === 'turnstile-failed' || errorCode === 'origin-required') {
            setVerifyNotice(
              locale === 'en'
                ? 'Verification did not pass — please try sending again in a moment.'
                : '人机验证未通过，请稍等片刻后重新发送。',
            );
          } else if (errorCode === 'clue-body-too-long') {
            setVerifyNotice(
              locale === 'en'
                ? 'Please keep your question within 400 characters.'
                : '问题请控制在 400 字以内。',
            );
          }
          return;
        }

        if (result) {
          const done = result;
          const degradedNotice = done.aiUsedFlag ? null : buildDegradedNotice(done.degradeReason, locale);
          setTurns((prev) =>
            prev.map((turn) =>
              turn.id === id
                ? {
                    ...turn,
                    answer: done,
                    error: null,
                    degradedNotice,
                    statusText: null,
                    streamingText: undefined,
                    streamingSegments: undefined,
                  }
                : turn,
            ),
          );
          if (done.sessionId && done.sessionId !== sessionIdRef.current) {
            setSessionId(done.sessionId);
            saveStoredSessionId(done.sessionId);
          }
          const hasCitations = Boolean(done.suggestedSlug || done.citations?.length);
          if (!done.aiUsedFlag && done.degradeReason !== 'scope-blocked' && !hasCitations) {
            void resolveSearchBackend()
              .then((backend) => backend.search(raw, 6))
              .then((hits) => {
                if (!mountedRef.current || requestSeqRef.current !== seq || hits.length === 0) return;
                const nextPosts: IntakeRelatedPost[] = hits
                  .filter((hit) => hit.url.startsWith('/posts/'))
                  .slice(0, 3)
                  .map((hit) => ({ title: hit.title, url: hit.url }));
                if (nextPosts.length === 0) return;
                setTurns((prev) =>
                  prev.map((turn) => (turn.id === id && turn.answer ? { ...turn, relatedPosts: nextPosts } : turn)),
                );
              })
              .catch(() => {});
          }
          return;
        }

        const fallback = buildLocalIntakeFallback(raw, errorCode, locale);
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === id
              ? { ...turn, answer: fallback.answer, error: null, relatedPosts: fallback.relatedPosts, degradedNotice: fallback.degradedNotice }
              : turn,
          ),
        );

        void resolveSearchBackend()
          .then((backend) => backend.search(raw, 6))
          .then((hits) => {
            if (!mountedRef.current || requestSeqRef.current !== seq || hits.length === 0) return;
            const nextPosts: IntakeRelatedPost[] = hits
              .filter((hit) => hit.url.startsWith('/posts/'))
              .slice(0, 3)
              .map((hit) => ({ title: hit.title, url: hit.url }));
            if (nextPosts.length === 0) return;
            setTurns((prev) =>
              prev.map((turn) => (turn.id === id && turn.answer ? { ...turn, relatedPosts: nextPosts } : turn)),
            );
          })
          .catch(() => {});
      } finally {
        if (abortControllerRef.current === controller) abortControllerRef.current = null;
      }
    },
    [draft, locale, waitForTurnstileToken],
  );

  const reset = useCallback(() => {
    inFlightRef.current = null;
    abortInFlight(false);
    setTurns([]);
    setDraft('');
    setVerifyNotice(null);
    setSessionId(null);
    clearStoredIntakeChat();
  }, [abortInFlight]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushTurnstileWaiters(null);
      abortInFlight(false);
    };
  }, [abortInFlight, flushTurnstileWaiters]);

  return {
    draft,
    draftOk,
    loading,
    verifying,
    turns,
    turnstileSiteKey,
    turnstileResetNonce,
    verifyNotice,
    onTurnstileToken,
    onTurnstileStatusChange,
    retryTurnstile,
    onDraftChange: setDraft,
    send,
    stop,
    reset,
  };
}
