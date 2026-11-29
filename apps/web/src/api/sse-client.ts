/**
 * 公开站 POST SSE 传输：统一 fetch、按空行切帧、严格校验事件类型与释放流锁。
 */
import { ApiError } from './http';

export interface PostSseOptions<TEvent extends { type: string }, TResult> {
  path: string;
  body: unknown;
  signal?: AbortSignal;
  invalidFrameError: string;
  parse: (raw: unknown) => TEvent | null;
  onStatus?: (status: number) => Promise<TResult> | TResult | undefined;
  onEvent: (event: TEvent) => TResult | undefined;
}

export async function consumePostSse<TEvent extends { type: string }, TResult>({
  path,
  body,
  signal,
  invalidFrameError,
  parse,
  onStatus,
  onEvent,
}: PostSseOptions<TEvent, TResult>): Promise<TResult> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
    signal,
  });

  if (onStatus) {
    const handled = await onStatus(res.status);
    if (handled !== undefined) return handled;
  }

  if (!res.ok || !res.body) throw new ApiError(`http-${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: TResult | undefined;

  try {
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const lines = frame.split('\n');
        const eventLine = lines.find((line) => line.startsWith('event: '));
        const dataLine = lines.find((line) => line.startsWith('data: '));
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine.slice(6)) as unknown;
        const kind = eventLine?.slice(7);
        const event = parse(payload);
        if (!event || kind !== event.type) throw new Error(invalidFrameError);
        const maybeResult = onEvent(event);
        if (maybeResult !== undefined) result = maybeResult;
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (result === undefined) throw new Error('stream-closed-without-done');
  return result;
}
