import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { extractHttpErrorMeta, openSseStream } from './sse';

function makeFakeResponse(overrides: { writableEnded?: boolean; destroyed?: boolean } = {}) {
  const headers = new Map<string, string>();
  const chunks: string[] = [];
  const res = {
    statusCode: 0,
    writableEnded: overrides.writableEnded ?? false,
    destroyed: overrides.destroyed ?? false,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    setHeader: vi.fn((name: string, value: string) => {
      headers.set(name, value);
    }),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    flush: vi.fn(),
    end: vi.fn(() => {
      res.writableEnded = true;
    }),
  };
  return { res, headers, chunks };
}

describe('sse helpers', () => {
  it('sets standard SSE headers, writes frames with and without id, and closes idempotently', () => {
    const { res, headers, chunks } = makeFakeResponse();
    const sse = openSseStream(res as never);

    expect(res.statusCode).toBe(200);
    expect(headers.get('Content-Type')).toBe('text/event-stream; charset=utf-8');
    expect(headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(headers.get('Connection')).toBe('keep-alive');
    expect(headers.get('X-Accel-Buffering')).toBe('no');
    expect(res.flushHeaders).toHaveBeenCalledTimes(1);

    expect(sse.writeEvent('delta', { delta: 'hi' })).toBe(true);
    expect(sse.writeEvent('done', { ok: true }, 'evt-2')).toBe(true);
    expect(chunks).toEqual([
      'event: delta\ndata: {"delta":"hi"}\n\n',
      'id: evt-2\nevent: done\ndata: {"ok":true}\n\n',
    ]);
    expect(res.flush).toHaveBeenCalledTimes(2);

    sse.close();
    expect(sse.isClosed()).toBe(true);
    expect(sse.writeEvent('delta', { delta: 'ignored' })).toBe(false);
    sse.close();
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it('skips writing when stream is already destroyed', () => {
    const { res } = makeFakeResponse({ destroyed: true });
    const sse = openSseStream(res as never);
    expect(sse.isClosed()).toBe(true);
    expect(sse.writeEvent('delta', { delta: 'late' })).toBe(false);
    expect(res.write).not.toHaveBeenCalled();
  });

  it('extracts structured HttpException metadata and falls back for generic errors', () => {
    const httpErr = new HttpException({ code: 'guest-quota-exceeded', message: '配额已用完' }, 429);
    expect(extractHttpErrorMeta(httpErr, 'fallback', '默认文案')).toEqual({
      code: 'guest-quota-exceeded',
      message: '配额已用完',
    });

    expect(extractHttpErrorMeta(new Error('boom'), 'stream-failed', '请稍后再试')).toEqual({
      code: 'stream-failed',
      message: '请稍后再试',
    });
  });
});
