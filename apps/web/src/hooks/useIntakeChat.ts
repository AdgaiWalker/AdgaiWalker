/**
 * useIntakeChat — 「问」的对话编排：流式提交 `/intake/stream`、可随时收回、AI 异常时无声接管。
 */
import { isValidClueBody } from '@walker/shared/assistant';
import type { SiteLocale } from '@walker/shared/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api/http';
import { publicApi, type IntakeConfigResult, type IntakeResult } from '../api/public-api';
import {
  preloadTurnstileApi,
  type TurnstileWidgetStatus,
} from '../components/ui/intake/TurnstileWidget';
import {
  clearCuspnowToolsSession,
  completeCuspnowToolsCallbackIfPresent,
  loadCuspnowToolsSession,
  startCuspnowToolsLogin,
  subscribeCuspnowSession,
  type CuspnowToolsSession,
} from '../shared/cuspnow-auth';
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

const TURNSTILE_WAIT_MS = 15_000;
const TURNSTILE_INTERACTIVE_WAIT_MS = 120_000;
/** Cloudflare Turnstile token 实际有效期 300s；超过 240s 主动丢弃并换新，防止后台静置后首次提交必败。 */
const TURNSTILE_TOKEN_TTL_MS = 240_000;

interface TurnstileWaiter {
  done: (token: string | null) => void;
  extend: (ms: number) => void;
}

let prewarmedConfigPromise: Promise<IntakeConfigResult | null> | null = null;

/** 路由意图预取（悬停/聚焦「问」链接）：提前请求 /intake/config 并在需要时预加载 Turnstile 脚本。 */
export function prewarmIntakeConfig(): void {
  if ((import.meta as { env?: { VITEST?: unknown } }).env?.VITEST) return;
  if (typeof window === 'undefined' || prewarmedConfigPromise) return;
  prewarmedConfigPromise = publicApi
    .intakeConfig?.()
    ?.then((cfg) => {
      if (cfg?.turnstileSiteKey) preloadTurnstileApi();
      return cfg ?? null;
    })
    .catch(() => {
      prewarmedConfigPromise = null;
      return null;
    }) ?? null;
}

function consumePrewarmedConfig(): Promise<IntakeConfigResult | null> | null {
  const hit = prewarmedConfigPromise;
  prewarmedConfigPromise = null;
  return hit;
}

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
  const [turnstileForceVisible, setTurnstileForceVisible] = useState(false);
  const [turnstileModalOpen, setTurnstileModalOpen] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [cuspnowIssuer, setCuspnowIssuer] = useState<string | null>(null);
  const [cuspnowClientId, setCuspnowClientId] = useState<string | null>(null);
  const [clubOrigin, setClubOrigin] = useState<string | null>(null);
  const [cuspnowSession, setCuspnowSession] = useState<CuspnowToolsSession | null>(() => loadCuspnowToolsSession());
  const [quotaPromptVisible, setQuotaPromptVisible] = useState(false);
  const cuspnowSessionRef = useRef<CuspnowToolsSession | null>(cuspnowSession);
  cuspnowSessionRef.current = cuspnowSession;
  const turnsRef = useRef<IntakeChatTurn[]>(turns);
  turnsRef.current = turns;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const turnstileSiteKeyRef = useRef<string | null>(turnstileSiteKey);
  turnstileSiteKeyRef.current = turnstileSiteKey;
  const turnstileTokenRef = useRef<string | null>(turnstileToken);
  turnstileTokenRef.current = turnstileToken;
  const turnstileIssuedAtRef = useRef(0);
  const turnstileStatusRef = useRef<'idle' | TurnstileWidgetStatus>('idle');
  const turnstileWaitersRef = useRef<TurnstileWaiter[]>([]);
  const pendingSendTextRef = useRef<string | null>(null);
  const turnstileAutoRetryCountRef = useRef(0);
  const verifyDismissedRef = useRef(false);
  const sendRef = useRef<(text?: string, options?: { autoRetry?: boolean }) => Promise<void>>(
    async () => {},
  );
  const configResolvedRef = useRef(false);
  const configPromiseRef = useRef<Promise<string | null> | null>(null);
  const verifyingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<{ id: string; body: string; clientRequestId: string } | null>(null);
  const mountedRef = useRef(true);

  const flushTurnstileWaiters = useCallback((token: string | null) => {
    const waiters = turnstileWaitersRef.current.splice(0);
    for (const waiter of waiters) waiter.done(token);
  }, []);

  const ensureIntakeConfig = useCallback((): Promise<string | null> => {
    if (configResolvedRef.current) return Promise.resolve(turnstileSiteKeyRef.current);
    if (configPromiseRef.current) return configPromiseRef.current;

    const prewarmed = consumePrewarmedConfig();
    const request = prewarmed ?? publicApi.intakeConfig?.()?.catch(() => null);
    if (!request) {
      configResolvedRef.current = true;
      return Promise.resolve(null);
    }

    const wrapped = request
      .then((cfg) => {
        if (!cfg) return null;
        const key = cfg.turnstileSiteKey ?? null;
        configResolvedRef.current = true;
        turnstileSiteKeyRef.current = key;
        if (mountedRef.current) {
          setTurnstileSiteKey(key);
          setCuspnowIssuer(cfg.cuspnowIssuer ?? null);
          setCuspnowClientId(cfg.cuspnowClientId ?? null);
          setClubOrigin(cfg.clubOrigin ?? null);
        }
        if (cfg.cuspnowIssuer && cfg.cuspnowClientId) {
          void completeCuspnowToolsCallbackIfPresent({
            issuer: cfg.cuspnowIssuer,
            clientId: cfg.cuspnowClientId,
          }).then(({ session, restoredDraft }) => {
            if (!mountedRef.current) return;
            if (session) {
              cuspnowSessionRef.current = session;
              setCuspnowSession(session);
              setQuotaPromptVisible(false);
            }
            if (restoredDraft && restoredDraft.trim()) {
              setDraft((current) => (current.trim() ? current : restoredDraft));
            }
          });
        }
        return key;
      })
      .catch(() => null)
      .finally(() => {
        if (configPromiseRef.current === wrapped) configPromiseRef.current = null;
      });

    configPromiseRef.current = wrapped;
    return wrapped;
  }, []);

  const onTurnstileToken = useCallback(
    (token: string | null) => {
      turnstileTokenRef.current = token;
      turnstileIssuedAtRef.current = token ? Date.now() : 0;
      setTurnstileToken(token);
      if (token) {
        setVerifyNotice(null);
        setTurnstileModalOpen(false);
        if (turnstileWaitersRef.current.length > 0) {
          flushTurnstileWaiters(token);
          return;
        }
        const queued = pendingSendTextRef.current;
        if (queued) {
          pendingSendTextRef.current = null;
          queueMicrotask(() => {
            if (mountedRef.current) {
              void sendRef.current(queued, { autoRetry: true });
            }
          });
        }
      }
    },
    [flushTurnstileWaiters],
  );

  const onTurnstileStatusChange = useCallback(
    (status: TurnstileWidgetStatus) => {
      turnstileStatusRef.current = status;
      if (status === 'interactive') {
        if (turnstileWaitersRef.current.length > 0) {
          for (const waiter of turnstileWaitersRef.current) {
            waiter.extend(TURNSTILE_INTERACTIVE_WAIT_MS);
          }
          setTurnstileModalOpen(true);
          setVerifyNotice(
            locale === 'en'
              ? 'Complete the check above — sends automatically.'
              : '完成验证后将自动发送。',
          );
        }
        return;
      }
      if (status === 'error') {
        setTurnstileForceVisible(true);
        flushTurnstileWaiters(null);
      }
    },
    [flushTurnstileWaiters, locale],
  );

  const dismissTurnstileModal = useCallback(() => {
    verifyDismissedRef.current = true;
    pendingSendTextRef.current = null;
    turnstileAutoRetryCountRef.current = 0;
    verifyingRef.current = false;
    setVerifying(false);
    setTurnstileModalOpen(false);
    setVerifyNotice(null);
    flushTurnstileWaiters(null);
  }, [flushTurnstileWaiters]);

  const waitForTurnstileToken = useCallback((timeoutMs = TURNSTILE_WAIT_MS): Promise<string | null> => {
    if (!turnstileSiteKeyRef.current) return Promise.resolve(null);
    if (turnstileTokenRef.current) return Promise.resolve(turnstileTokenRef.current);
    if (turnstileStatusRef.current === 'error') {
      turnstileStatusRef.current = 'loading';
      setTurnstileForceVisible(true);
      setTurnstileResetNonce((n) => n + 1);
    }
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const waiter: TurnstileWaiter = {
        done: (tok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const idx = turnstileWaitersRef.current.indexOf(waiter);
          if (idx >= 0) turnstileWaitersRef.current.splice(idx, 1);
          resolve(tok);
        },
        extend: (ms) => {
          if (settled) return;
          clearTimeout(timer);
          timer = setTimeout(() => waiter.done(null), ms);
        },
      };
      timer = setTimeout(() => waiter.done(null), timeoutMs);
      turnstileWaitersRef.current.push(waiter);
    });
  }, []);

  const retryTurnstile = useCallback(() => {
    verifyDismissedRef.current = false;
    setVerifyNotice(null);
    turnstileTokenRef.current = null;
    turnstileIssuedAtRef.current = 0;
    turnstileStatusRef.current = 'loading';
    setTurnstileToken(null);
    setTurnstileForceVisible(true);
    setTurnstileModalOpen(true);
    if (!turnstileSiteKeyRef.current) {
      configResolvedRef.current = false;
      void ensureIntakeConfig();
    }
    setTurnstileResetNonce((n) => n + 1);
  }, [ensureIntakeConfig]);

  useEffect(() => {
    saveStoredTurns(turns);
  }, [turns]);

  useEffect(() => {
    void ensureIntakeConfig();
  }, [ensureIntakeConfig]);

  useEffect(() => {
    return subscribeCuspnowSession((next) => {
      cuspnowSessionRef.current = next;
      setCuspnowSession(next);
      if (next) setQuotaPromptVisible(false);
    });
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
    async (text?: string, options?: { autoRetry?: boolean }) => {
      const raw = (text ?? draft).trim();
      if (!isValidClueBody(raw) || inFlightRef.current || verifyingRef.current) return;

      if (!options?.autoRetry) {
        turnstileAutoRetryCountRef.current = 0;
        pendingSendTextRef.current = null;
      }
      verifyDismissedRef.current = false;

      let usedToken: string | null = null;
      if (!configResolvedRef.current) {
        verifyingRef.current = true;
        setVerifying(true);
        setVerifyNotice(null);
        try {
          await ensureIntakeConfig();
        } finally {
          verifyingRef.current = false;
          if (mountedRef.current) setVerifying(false);
        }
        if (!mountedRef.current || verifyDismissedRef.current) return;
      }

      const activeAuthToken =
        cuspnowSessionRef.current && cuspnowSessionRef.current.expiresAtMs > Date.now()
          ? cuspnowSessionRef.current.accessToken
          : null;

      if (turnstileSiteKeyRef.current && !activeAuthToken) {
        usedToken = turnstileTokenRef.current;
        if (usedToken && Date.now() - turnstileIssuedAtRef.current >= TURNSTILE_TOKEN_TTL_MS) {
          usedToken = null;
          turnstileTokenRef.current = null;
          turnstileIssuedAtRef.current = 0;
          turnstileStatusRef.current = 'loading';
          setTurnstileToken(null);
          setTurnstileResetNonce((n) => n + 1);
        }
        if (!usedToken) {
          verifyingRef.current = true;
          setVerifying(true);
          setVerifyNotice(null);
          try {
            usedToken = await waitForTurnstileToken(TURNSTILE_WAIT_MS);
          } finally {
            verifyingRef.current = false;
            if (mountedRef.current) setVerifying(false);
          }
          if (!mountedRef.current || verifyDismissedRef.current) return;
          if (!usedToken) {
            if (turnstileAutoRetryCountRef.current < 1) {
              turnstileAutoRetryCountRef.current += 1;
              pendingSendTextRef.current = raw;
            }
            setTurnstileForceVisible(true);
            setTurnstileModalOpen(true);
            setTurnstileResetNonce((n) => n + 1);
            setDraft((current) => (current.trim() ? current : raw));
            setVerifyNotice(
              locale === 'en'
                ? 'Check not ready yet — sends automatically once done.'
                : '验证尚未就绪，完成后自动发送。',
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
      const uiBlockVersions = new Map<string, { revision: number; streaming: boolean; retracted: boolean }>();
      trackJourneyAct('ask_send', { surface: 'tools', clientRequestId });
      let result: IntakeResult | undefined;
      let errorCode: string | undefined;
      let resetTriggeredInFinally = false;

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
            accessToken: activeAuthToken,
            signal: controller.signal,
            onStatus: (statusText) => {
              if (!statusText || !mountedRef.current || requestSeqRef.current !== seq) return;
              setTurns((prev) =>
                prev.map((turn) => {
                  if (turn.id !== id) return turn;
                  const trace = [...(turn.streamingTrace ?? [])].map((item) =>
                    item.status === 'running' ? { ...item, status: 'ok' as const } : item,
                  );
                  if (!trace.some((item) => item.label === statusText)) {
                    trace.push({
                      id: `trace-${trace.length + 1}`,
                      tool: 'site',
                      label: statusText,
                      status: 'running',
                    });
                  }
                  return { ...turn, statusText, streamingTrace: trace };
                }),
              );
            },
            onUiBlock: (block) => {
              if (!mountedRef.current || requestSeqRef.current !== seq) return;
              const tracked = uiBlockVersions.get(block.id);
              if (tracked?.retracted) return;
              if (block.version === 2) {
                if (tracked) {
                  if (block.revision <= tracked.revision) return;
                  if (!tracked.streaming && block.streaming) return;
                }
                uiBlockVersions.set(block.id, {
                  revision: block.revision,
                  streaming: Boolean(block.streaming),
                  retracted: false,
                });
              } else {
                uiBlockVersions.set(block.id, { revision: 1, streaming: false, retracted: false });
              }
              setTurns((prev) =>
                prev.map((turn) => {
                  if (turn.id !== id) return turn;
                  const segs = [...(turn.streamingSegments ?? [])];
                  const existingIdx = segs.findIndex(
                    (s) => s.type === 'ui' && s.block.id === block.id,
                  );
                  if (existingIdx !== -1) {
                    const prevSeg = segs[existingIdx]!;
                    if (
                      prevSeg.type === 'ui' &&
                      prevSeg.block.version === 2 &&
                      block.version === 2 &&
                      (block.revision <= prevSeg.block.revision ||
                        (!prevSeg.block.streaming && block.streaming))
                    ) {
                      return turn;
                    }
                    segs[existingIdx] = { type: 'ui', block };
                  } else {
                    segs.push({ type: 'ui', block });
                  }
                  const trace = (turn.streamingTrace ?? []).map((item) =>
                    item.status === 'running' ? { ...item, status: 'ok' as const } : item,
                  );
                  return {
                    ...turn,
                    statusText: null,
                    streamingTrace: trace.length > 0 ? trace : turn.streamingTrace,
                    streamingSegments: segs,
                  };
                }),
              );
            },
            onUiRetract: (retractId) => {
              if (!retractId || !mountedRef.current || requestSeqRef.current !== seq) return;
              uiBlockVersions.set(retractId, {
                revision: Number.POSITIVE_INFINITY,
                streaming: false,
                retracted: true,
              });
              setTurns((prev) =>
                prev.map((turn) => {
                  if (turn.id !== id) return turn;
                  const segs = (turn.streamingSegments ?? []).filter(
                    (s) => !(s.type === 'ui' && s.block.id === retractId),
                  );
                  return { ...turn, streamingSegments: segs };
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
                  const trace = (turn.streamingTrace ?? []).map((item) =>
                    item.status === 'running' ? { ...item, status: 'ok' as const } : item,
                  );
                  return {
                    ...turn,
                    statusText: null,
                    streamingTrace: trace.length > 0 ? trace : turn.streamingTrace,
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
            resetTriggeredInFinally = true;
            turnstileTokenRef.current = null;
            turnstileIssuedAtRef.current = 0;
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
          errorCode === 'origin-required' ||
          errorCode === 'auth-token-expired' ||
          errorCode === 'invalid-auth-token' ||
          (errorCode === 'guest-quota-exceeded' && Boolean(cuspnowIssuer) && !activeAuthToken)
        ) {
          setTurns((prev) => prev.filter((turn) => turn.id !== id));
          setDraft((current) => (current.trim() ? current : raw));
          if (errorCode === 'auth-token-expired' || errorCode === 'invalid-auth-token') {
            clearCuspnowToolsSession();
            cuspnowSessionRef.current = null;
            setCuspnowSession(null);
            setQuotaPromptVisible(true);
            return;
          }
          if (errorCode === 'guest-quota-exceeded') {
            setQuotaPromptVisible(true);
            return;
          }
          if (errorCode === 'turnstile-failed' || errorCode === 'origin-required') {
            if (errorCode === 'turnstile-failed') {
              if (!turnstileSiteKeyRef.current) {
                configResolvedRef.current = false;
                void ensureIntakeConfig();
              }
              if (turnstileAutoRetryCountRef.current < 1) {
                turnstileAutoRetryCountRef.current += 1;
                pendingSendTextRef.current = raw;
              }
              setTurnstileForceVisible(true);
              setTurnstileModalOpen(true);
              if (!resetTriggeredInFinally) {
                setTurnstileResetNonce((n) => n + 1);
              }
            }
            setVerifyNotice(
              locale === 'en'
                ? 'Verification did not pass — retry above.'
                : '验证未通过，完成后自动重发。',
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
          turnstileAutoRetryCountRef.current = 0;
          pendingSendTextRef.current = null;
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
          prev.map((turn) => {
            if (turn.id !== id) return turn;
            const nextTrace = (turn.streamingTrace ?? []).map((item) =>
              item.status === 'running' ? { ...item, status: 'error' as const } : item,
            );
            return {
              ...turn,
              answer: fallback.answer,
              error: null,
              relatedPosts: fallback.relatedPosts,
              degradedNotice: fallback.degradedNotice,
              streamingTrace: nextTrace.length > 0 ? nextTrace : turn.streamingTrace,
            };
          }),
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
    [draft, ensureIntakeConfig, locale, waitForTurnstileToken],
  );

  sendRef.current = send;

  const reset = useCallback(() => {
    inFlightRef.current = null;
    pendingSendTextRef.current = null;
    turnstileAutoRetryCountRef.current = 0;
    verifyDismissedRef.current = false;
    verifyingRef.current = false;
    setVerifying(false);
    setTurnstileModalOpen(false);
    flushTurnstileWaiters(null);
    abortInFlight(false);
    setTurns([]);
    setDraft('');
    setVerifyNotice(null);
    setSessionId(null);
    clearStoredIntakeChat();
  }, [abortInFlight, flushTurnstileWaiters]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushTurnstileWaiters(null);
      abortInFlight(false);
    };
  }, [abortInFlight, flushTurnstileWaiters]);

  const loginWithCuspnow = useCallback(() => {
    if (!cuspnowIssuer || !cuspnowClientId) return;
    void startCuspnowToolsLogin({
      issuer: cuspnowIssuer,
      clientId: cuspnowClientId,
      pendingDraft: draft,
    });
  }, [cuspnowClientId, cuspnowIssuer, draft]);

  return {
    draft,
    draftOk,
    loading,
    verifying,
    turns,
    turnstileSiteKey,
    turnstileResetNonce,
    turnstileForceVisible,
    turnstileModalOpen,
    verifyNotice,
    cuspnowIssuer,
    clubOrigin,
    cuspnowUser: cuspnowSession ? { handle: cuspnowSession.handle } : null,
    quotaPromptVisible,
    loginWithCuspnow,
    onTurnstileToken,
    onTurnstileStatusChange,
    dismissTurnstileModal,
    retryTurnstile,
    onDraftChange: setDraft,
    send,
    stop,
    reset,
  };
}
