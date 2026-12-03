import type { Response } from 'express';
export { extractHttpErrorMeta } from './http-error';

export interface SseStreamWriter {
  writeEvent(event: string, data: unknown, id?: string): boolean;
  close(): void;
  isClosed(): boolean;
}

/** 初始化 SSE 响应头并立即刷新，返回带状态守卫的帧写入器。 */
export function openSseStream(res: Response): SseStreamWriter {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const isClosed = () => res.writableEnded || res.destroyed;
  return {
    isClosed,
    writeEvent: (event: string, data: unknown, id?: string) => {
      if (isClosed()) return false;
      const prefix = id !== undefined ? `id: ${id}\n` : '';
      res.write(`${prefix}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const flushable = res as Response & { flush?: () => void };
      flushable.flush?.();
      return true;
    },
    close: () => {
      if (!res.writableEnded) res.end();
    },
  };
}
