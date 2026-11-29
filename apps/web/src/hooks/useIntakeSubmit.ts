/**
 * useIntakeSubmit — 卡口提交：调 `/intake` 并把「结果 / 可读错误」交回调用方。
 *
 * 展示层（对话流）自己决定每条消息怎么呈现，所以这里不持有结果状态，
 * 只负责 loading 与错误翻译，避免又养一份会被覆盖的 result/error。
 */
import { useCallback, useState } from 'react';
import { formatApiError } from '../api/format-api-error';
import { ApiError } from '../api/http';
import { publicApi, type IntakeResult } from '../api/public-api';

/** 失败时 result 为 null 且带上可读原因与错误码（调用方挂到对应消息或无声降级） */
export type IntakeSubmitOutcome = {
  result: IntakeResult | null;
  error: string | null;
  errorCode?: string;
};

export type IntakeSubmitOptions = {
  quota?: number;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string | null;
  source?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
};

export function useIntakeSubmit() {
  const [loading, setLoading] = useState(false);

  const submit = useCallback(
    async (
      raw: string,
      quotaOrOptions?: number | IntakeSubmitOptions,
    ): Promise<IntakeSubmitOutcome> => {
      setLoading(true);
      const quota =
        typeof quotaOrOptions === 'number'
          ? quotaOrOptions
          : quotaOrOptions?.quota;
      const opts =
        typeof quotaOrOptions === 'object' && quotaOrOptions !== null
          ? quotaOrOptions
          : undefined;

      try {
        let result: IntakeResult;
        if (opts?.onDelta && typeof publicApi.intakeStream === 'function') {
          result = await publicApi.intakeStream({
            body: raw,
            source: opts.source ?? 'tools-visitor',
            history: opts.history,
            sessionId: opts.sessionId,
            signal: opts.signal,
            onDelta: opts.onDelta,
          });
        } else if (opts && (opts.history || opts.sessionId || opts.source || opts.signal)) {
          result = await publicApi.intake(raw, {
            source: opts.source ?? 'tools-visitor',
            history: opts.history,
            sessionId: opts.sessionId,
            signal: opts.signal,
          });
        } else {
          result = await publicApi.intake(raw);
        }
        return { result, error: null };
      } catch (e) {
        if (opts?.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
          return { result: null, error: '已打断生成。', errorCode: 'client-abort' };
        }
        return {
          result: null,
          error: formatApiError(e, quota),
          errorCode: e instanceof ApiError ? e.code : 'network-error',
        };
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  return { loading, submit };
}
