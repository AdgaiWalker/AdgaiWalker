/**
 * 公开站 POST SSE 传输：统一 fetch、按空行切帧、严格校验事件类型与释放流锁。
 */
import { parseJsonResponse, readApiErrorPayload } from '@walker/browser/http';
import { ApiError } from './http';

export interface PostSseOptions<TEvent extends { type: string }, TResult> {
  path: string;
  body: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  invalidFrameError: string;
  parse: (raw: unknown) => TEvent | null;
  onStatus?: (status: number) => Promise<TResult> | TResult | undefined;
  onEvent: (event: TEvent) => TResult | undefined;
}

export async function consumePostSse<TEvent extends { type: string }, TResult>({
  path,
  body,
  headers,
  signal,
  invalidFrameError,
  parse,
  onStatus,
  onEvent,
}: PostSseOptions<TEvent, TResult>): Promise<TResult> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
    credentials: 'include',
    body: JSON.stringify(body),
    signal,
  });

  if (onStatus) {
    const handled = await onStatus(res.status);
    if (handled !== undefined) return handled;
  }

  if (!res.ok || !res.body) {
    let code = `http-${res.status}`;
    let message: string | undefined;
    if (!res.ok) {
      const parsed = await parseJsonResponse(res).catch(() => null);
      const payload = parsed && parsed.ok ? readApiErrorPayload(parsed.data) : null;
      if (payload?.code) code = payload.code;
      if (payload?.message) message = payload.message;
    }
    throw new ApiError(code, message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: TResult | undefined;

  const dispatchFrame = (frame: string): void => {
    const lines = frame.split('\n');
    let kind: string | undefined;
    const dataParts: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) kind = line.slice(6).trim();
      else if (line.startsWith('data:')) dataParts.push(line.slice(5).trimStart());
    }
    if (dataParts.length === 0) return;
    let payload: unknown;
    try {
      payload = JSON.parse(dataParts.join('\n')) as unknown;
    } catch {
      throw new Error(invalidFrameError);
    }
    const event = parse(payload);
    if (!event || kind !== event.type) throw new Error(invalidFrameError);
    const maybeResult = onEvent(event);
    if (maybeResult !== undefined) result = maybeResult;
  };

  const drainBuffer = (flushAll = false): void => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let sep: number;
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      dispatchFrame(frame);
    }
    if (flushAll && buffer.trim()) {
      const rest = buffer;
      buffer = '';
      dispatchFrame(rest);
    }
  };

  try {
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) {
        buffer += decoder.decode();
        drainBuffer(true);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      drainBuffer(false);
    }
  } finally {
    if (result === undefined) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  if (result === undefined) throw new Error('stream-closed-without-done');
  return result;
}
