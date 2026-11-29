import { HttpException } from '@nestjs/common';
import type { Response } from 'express';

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

/** 从 Nest HttpException 或普通异常中提取统一错误码与可读消息。 */
export function extractHttpErrorMeta(
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): { code: string; message: string } {
  const response = error instanceof HttpException ? error.getResponse() : null;
  const record =
    typeof response === 'object' && response !== null
      ? (response as Record<string, unknown>)
      : null;
  return {
    code: typeof record?.code === 'string' && record.code ? record.code : fallbackCode,
    message: typeof record?.message === 'string' && record.message ? record.message : fallbackMessage,
  };
}
