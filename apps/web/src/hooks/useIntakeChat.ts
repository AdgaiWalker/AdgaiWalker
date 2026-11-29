/**
 * useIntakeChat — 「问」的对话编排：一问一答、可随时收回、AI 异常时无声接管。
 *
 * 提交走 useIntakeSubmit → `/intake/stream`（404 自动回落 `/intake`）；
 * 中途打断时撤销当轮并把原话还回输入框；
 * 网络/服务异常或额度耗尽时无声切换为本地规则拆解与站内相关文章。
 */
import {
  CLUE_BODY_MIN_LENGTH,
  CLUE_QUOTA_MIN_LENGTH,
  GUEST_INTAKE_QUOTA,
  RATE_LIMITS,
  RATE_WINDOW_MINUTES,
  isValidClueBody,
} from '@walker/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  publicApi,
  type IntakePublicConfig,
} from '../api/public-api';
import { writeIntakeResult } from '../lib/intake-result-store';
import { trackWebEvent } from '../lib/web-telemetry';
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
import { useIntakeSubmit } from './useIntakeSubmit';

export type { IntakeChatTurn, IntakeRelatedPost };

export function useIntakeChat() {
  const { loading, submit } = useIntakeSubmit();
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<IntakeChatTurn[]>(() => loadStoredTurns());
  const [sessionId, setSessionId] = useState<string | null>(() => loadStoredSessionId());
  const turnsRef = useRef<IntakeChatTurn[]>(turns);
  turnsRef.current = turns;
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<{ id: string; body: string } | null>(null);
  const mountedRef = useRef(true);
  const [config, setConfig] = useState<IntakePublicConfig>({
    guestQuota: GUEST_INTAKE_QUOTA,
    quotaMinLength: CLUE_QUOTA_MIN_LENGTH,
    rateLimit: RATE_LIMITS.guestPerWindow,
    rateWindowMinutes: RATE_WINDOW_MINUTES,
  });

  useEffect(() => {
    saveStoredTurns(turns);
  }, [turns]);

  useEffect(() => {
    let active = true;
    publicApi
      .intakeConfig()
      .then((cfg) => {
        if (active && cfg && typeof cfg.guestQuota === 'number') {
          setConfig(cfg);
        }
      })
      .catch(() => {
        /* 静默保留默认配置 */
      });
    return () => {
      active = false;
    };
  }, []);

  const draftOk = useMemo(() => isValidClueBody(draft), [draft]);
  const remaining = Math.max(0, CLUE_BODY_MIN_LENGTH - draft.trim().length);

  const stop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const pending = inFlightRef.current;
    if (pending) {
      inFlightRef.current = null;
      setTurns((prev) => prev.filter((turn) => turn.id !== pending.id));
      setDraft((current) => (current.trim() ? current : pending.body));
    }
  }, []);

  const send = useCallback(
    async (text?: string) => {
      const raw = (text ?? draft).trim();
      if (!isValidClueBody(raw) || loading) return;

      const id = `turn-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 7)}`;
      const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];
      for (const turn of turnsRef.current) {
        if (turn.body) history.push({ role: 'user', text: turn.body });
        if (turn.answer?.nextStep) {
          history.push({ role: 'assistant', text: turn.answer.nextStep });
        }
      }
      const trimmedHistory = history.slice(-6);

      setDraft('');
      setTurns((prev) => [
        ...prev,
        { id, body: raw, answer: null, error: null },
      ]);

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = { id, body: raw };
      let receivedDelta = false;

      try {
        const { result, errorCode } = await submit(raw, {
          quota: config.guestQuota,
          history: trimmedHistory,
          sessionId,
          signal: controller.signal,
          onDelta: (delta) => {
            if (!delta) return;
            receivedDelta = true;
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === id
                  ? { ...turn, streamingText: `${turn.streamingText ?? ''}${delta}` }
                  : turn,
              ),
            );
          },
        });

        if (inFlightRef.current?.id === id) {
          inFlightRef.current = null;
        }

        if (
          controller.signal.aborted ||
          errorCode === 'client-abort' ||
          errorCode === 'clue-body-too-short' ||
          errorCode === 'validation-error'
        ) {
          setTurns((prev) => prev.filter((turn) => turn.id !== id));
          setDraft((current) => (current.trim() ? current : raw));
          return;
        }

        if (result) {
          setTurns((prev) =>
            prev.map((turn) =>
              turn.id === id
                ? {
                    ...turn,
                    answer: result,
                    error: null,
                    streamingText: undefined,
                    streamed: receivedDelta,
                  }
                : turn,
            ),
          );
          if (result.sessionId && result.sessionId !== sessionId) {
            setSessionId(result.sessionId);
            saveStoredSessionId(result.sessionId);
          }
          writeIntakeResult({ result, body: raw });
          return;
        }

        const fallback = buildLocalIntakeFallback(raw, errorCode);
        trackWebEvent('web.ai_graceful_degraded', {
          surface: 'tools',
          code: errorCode ?? 'intake-error',
        });

        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === id
              ? {
                  ...turn,
                  answer: fallback.answer,
                  error: null,
                  relatedPosts: fallback.relatedPosts,
                  degradedNotice: fallback.degradedNotice,
                }
              : turn,
          ),
        );
        writeIntakeResult({ result: fallback.answer, body: raw });

        void resolveSearchBackend()
          .then((backend) => backend.search(raw, 3))
          .then((hits) => {
            if (!mountedRef.current || hits.length === 0) return;
            const nextPosts: IntakeRelatedPost[] = hits
              .slice(0, 3)
              .map((hit) => ({ title: hit.title, url: hit.url }));
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === id && turn.answer
                  ? { ...turn, relatedPosts: nextPosts }
                  : turn,
              ),
            );
          })
          .catch(() => {
            /* 索引不可用时保留初始 localHits */
          });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [config.guestQuota, draft, loading, sessionId, submit],
  );

  const reset = useCallback(() => {
    inFlightRef.current = null;
    stop();
    setTurns([]);
    setDraft('');
    setSessionId(null);
    clearStoredIntakeChat();
  }, [stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [stop]);

  return {
    draft,
    draftOk,
    remaining,
    minLength: CLUE_BODY_MIN_LENGTH,
    quotaMinLength: config.quotaMinLength,
    config,
    loading,
    turns,
    onDraftChange: setDraft,
    send,
    stop,
    reset,
  };
}
