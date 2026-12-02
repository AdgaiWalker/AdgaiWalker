import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaAdapter } from '../adapters/prisma.adapter';
import { ADMIN_BACKGROUND_POLL_HEADER } from './admin-background-request';
import { AdminRequestLogMiddleware } from './admin-request-log.middleware';

function createMockLog() {
  const create = vi.fn().mockResolvedValue(undefined);
  const update = vi.fn().mockResolvedValue(undefined);
  const prisma = { requireClient: () => ({ adminRequestLog: { create, update } }) } as unknown as PrismaAdapter;
  return {
    prisma,
    begin: create,
    finish: update,
  };
}

function createMockReq(opts: {
  method?: string;
  originalUrl?: string;
  baseUrl?: string;
  routePath?: string;
  headers?: Record<string, string>;
} = {}): Request {
  const headers = opts.headers ?? {};
  return {
    method: opts.method ?? 'POST',
    originalUrl: opts.originalUrl ?? '/admin/content/release/prepare',
    baseUrl: opts.baseUrl ?? '',
    route: opts.routePath ? { path: opts.routePath } : undefined,
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function createMockRes(statusCode = 200): {
  res: Response & EventEmitter;
  state: { status: number; body: unknown };
} {
  const emitter = new EventEmitter();
  const state = { status: statusCode, body: null as unknown };
  const res = Object.assign(emitter, {
    statusCode,
    status(code: number) {
      this.statusCode = code;
      state.status = code;
      return this;
    },
    json(payload: unknown) {
      state.body = payload;
      return this;
    },
  }) as unknown as Response & EventEmitter;
  return { res, state };
}

describe('AdminRequestLogMiddleware', () => {
  it('正常完成请求只在 finish 落盘一次，后续 close 不重复写', async () => {
    const log = createMockLog();
    const middleware = new AdminRequestLogMiddleware(log.prisma);
    const req = createMockReq({
      method: 'POST',
      baseUrl: '/admin/content',
      routePath: '/release/prepare',
    });
    const { res } = createMockRes(201);
    const next = vi.fn();

    await middleware.use(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(log.begin).toHaveBeenCalledWith({
      data: expect.objectContaining({
        method: 'POST',
        path: '[pending]',
      }),
    });

    res.emit('finish');
    res.emit('close');

    expect(log.finish).toHaveBeenCalledTimes(1);
    expect(log.finish).toHaveBeenCalledWith({
      where: { id: expect.any(String) },
      data: {
        path: '/admin/content/release/prepare',
        statusCode: 201,
        durationMs: expect.any(Number),
      },
    });
  });

  it('客户端在 finish 前中断连接（close）时记录 499 与 [aborted]，不遗留 [pending]', async () => {
    const log = createMockLog();
    const middleware = new AdminRequestLogMiddleware(log.prisma);
    const req = createMockReq({ method: 'GET', originalUrl: '/admin/ops/overview' });
    const { res } = createMockRes(200);
    const next = vi.fn();

    await middleware.use(req, res, next);
    res.emit('close');

    expect(log.finish).toHaveBeenCalledTimes(1);
    expect(log.finish).toHaveBeenCalledWith({
      where: { id: expect.any(String) },
      data: {
        path: '[aborted]',
        statusCode: 499,
        durationMs: expect.any(Number),
      },
    });
  });

  it('中断时若已解析出路由模板则保留模板，且状态码 >= 400 时保留原状态码', async () => {
    const log = createMockLog();
    const middleware = new AdminRequestLogMiddleware(log.prisma);
    const req = createMockReq({
      method: 'POST',
      baseUrl: '/admin',
      routePath: '/content/:slug',
    });
    const { res } = createMockRes(502);
    const next = vi.fn();

    await middleware.use(req, res, next);
    res.emit('close');

    expect(log.finish).toHaveBeenCalledTimes(1);
    expect(log.finish).toHaveBeenCalledWith({
      where: { id: expect.any(String) },
      data: {
        path: '/admin/content/:slug',
        statusCode: 502,
        durationMs: expect.any(Number),
      },
    });
  });

  it('后台轮询 GET 请求跳过审计，且 begin 写入失败时 fail-closed 返回 503', async () => {
    const log = createMockLog();
    const middleware = new AdminRequestLogMiddleware(log.prisma);

    const pollReq = createMockReq({
      method: 'GET',
      originalUrl: '/ops/runtime/logs',
      headers: { [ADMIN_BACKGROUND_POLL_HEADER]: '1' },
    });
    const pollRes = createMockRes(200).res;
    const pollNext = vi.fn();
    await middleware.use(pollReq, pollRes, pollNext);
    expect(pollNext).toHaveBeenCalledTimes(1);
    expect(log.begin).not.toHaveBeenCalled();

    log.begin.mockRejectedValueOnce(new Error('sqlite busy'));
    const failReq = createMockReq({ method: 'POST', originalUrl: '/admin/content/save' });
    const { res: failRes, state } = createMockRes(200);
    const failNext = vi.fn();
    await middleware.use(failReq, failRes, failNext);
    expect(failNext).not.toHaveBeenCalled();
    expect(state.status).toBe(503);
    expect(state.body).toMatchObject({ code: 'admin-log-unavailable' });
  });
});
