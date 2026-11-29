/**
 * useIntakeChat — 「问」的对话编排：一问一答、可随时收回、AI 异常时无声接管。
 *
 * 提交走 useIntakeSubmit → `/intake`；
 * 中途打断时撤销当轮并把原话还回输入框；
 * 网络/服务异常或额度耗尽时无声切换为本地规则拆解与站内相关文章。
 */
import {
  CLUE_BODY_MIN_LENGTH,
  CLUE_QUOTA_MIN_LENGTH,
  DEFAULT_QUICK_REPLIES,
  GUEST_INTAKE_QUOTA,
  RATE_LIMITS,
  RATE_WINDOW_MINUTES,
  isValidClueBody,
  ruleNextStep,
} from '@walker/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  publicApi,
  type IntakePublicConfig,
  type IntakeResult,
} from '../api/public-api';
import { getAllItems } from '../content';
import { writeIntakeResult } from '../lib/intake-result-store';
import { trackWebEvent } from '../lib/web-telemetry';
import { resolveSearchBackend } from '../shared/search-backend';
import { searchContentItems } from '../shared/search-content';
import { useIntakeSubmit } from './useIntakeSubmit';

export type IntakeRelatedPost = {
  title: string;
  url: string;
};

export type IntakeChatTurn = {
  id: string;
  body: string;
  /** 失败转本地兜底时仍给出确定性 answer，绝不留下死胡同 */
  answer: IntakeResult | null;
  error: string | null;
  relatedPosts?: IntakeRelatedPost[];
  degradedNotice?: string | null;
  /** 流式生成中的增量原文，结束后切为正式步骤排版 */
  streamingText?: string;
  /** 本轮已通过 SSE 流式呈现，落定后跳过重复打字机重播 */
  streamed?: boolean;
  /** 首屏从 sessionStorage 还原，跳过重播逐字动效 */
  restored?: boolean;
};

const STORAGE_CHAT_KEY = 'walker:intake-chat-turns';
const STORAGE_SESSION_KEY = 'walker:intake-chat-session-id';

function loadStoredTurns(): IntakeChatTurn[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (turn): turn is IntakeChatTurn =>
          Boolean(turn && typeof turn === 'object' && turn.answer),
      )
      .map((turn) => ({ ...turn, restored: true }));
  } catch {
    return [];
  }
}

function loadStoredSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(STORAGE_SESSION_KEY);
  } catch {
    return null;
  }
}

export function useIntakeChat() {
  const { loading, submit } = useIntakeSubmit();
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<IntakeChatTurn[]>(() => loadStoredTurns());
  const [sessionId, setSessionId] = useState<string | null>(() => loadStoredSessionId());
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<{ id: string; body: string } | null>(null);
  const mountedRef = useRef(true);
  const [config, setConfig] = useState<IntakePublicConfig>({
    guestQuota: GUEST_INTAKE_QUOTA,
    quotaMinLength: CLUE_QUOTA_MIN_LENGTH,
    rateLimit: RATE_LIMITS.guestPerWindow,
    rateWindowMinutes: RATE_WINDOW_MINUTES,
  });

  // 持久化已完成对话流，刷新页面不丢失；跳过瞬态 restored 标记
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const completed = turns
        .filter((turn) => Boolean(turn.answer))
        .map(({ restored: _restored, streamed: _streamed, streamingText: _streamingText, ...rest }) => rest);
      if (completed.length === 0) {
        window.sessionStorage.removeItem(STORAGE_CHAT_KEY);
      } else {
        window.sessionStorage.setItem(STORAGE_CHAT_KEY, JSON.stringify(completed));
      }
    } catch {
      /* sessionStorage 不可用时静默跳过 */
    }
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
      setDraft('');
      setTurns((prev) => [
        ...prev,
        { id, body: raw, answer: null, error: null },
      ]);

      const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];
      for (const turn of turns) {
        if (turn.body) history.push({ role: 'user', text: turn.body });
        if (turn.answer?.nextStep) {
          history.push({ role: 'assistant', text: turn.answer.nextStep });
        }
      }
      const trimmedHistory = history.slice(-6);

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

        if (controller.signal.aborted || errorCode === 'client-abort') {
          setTurns((prev) => prev.filter((turn) => turn.id !== id));
          setDraft((current) => (current.trim() ? current : raw));
          return;
        }

        if (errorCode === 'clue-body-too-short' || errorCode === 'validation-error') {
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
            try {
              window.sessionStorage.setItem(STORAGE_SESSION_KEY, result.sessionId);
            } catch {}
          }
          writeIntakeResult({ result, body: raw });
          return;
        }

        const local = ruleNextStep(raw);
        const fallbackAnswer: IntakeResult = {
          clueId: 'local-fallback',
          nextStep: local.nextStep,
          bucketId: local.bucketId,
          aiUsedFlag: false,
          poolStatus: 'local',
          quickReplies:
            DEFAULT_QUICK_REPLIES[local.bucketId] ?? DEFAULT_QUICK_REPLIES.default,
        };
        const localHits: IntakeRelatedPost[] = searchContentItems(
          getAllItems(),
          raw,
          3,
        ).map((hit) => ({ title: hit.title, url: hit.url }));
        const degradedNotice =
          errorCode === 'guest-quota-exceeded'
            ? '免费 AI 次数已用完，已切换为本地拆解'
            : errorCode === 'rate-limited'
              ? '提问较频繁，先提供本地拆解'
              : null;

        trackWebEvent('web.ai_graceful_degraded', {
          surface: 'tools',
          code: errorCode ?? 'intake-error',
        });

        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === id
              ? {
                  ...turn,
                  answer: fallbackAnswer,
                  error: null,
                  relatedPosts: localHits,
                  degradedNotice,
                }
              : turn,
          ),
        );
        writeIntakeResult({ result: fallbackAnswer, body: raw });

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
            /* 索引不可用时保留 localHits */
          });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [config.guestQuota, draft, loading, sessionId, submit, turns],
  );

  const reset = useCallback(() => {
    inFlightRef.current = null;
    stop();
    setTurns([]);
    setDraft('');
    setSessionId(null);
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(STORAGE_CHAT_KEY);
        window.sessionStorage.removeItem(STORAGE_SESSION_KEY);
      }
    } catch {}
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
