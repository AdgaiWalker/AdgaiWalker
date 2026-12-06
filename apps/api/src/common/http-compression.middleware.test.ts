import http from 'node:http';
import zlib from 'node:zlib';
import type { Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openSseStream } from './sse';
import { httpCompressionMiddleware } from './http-compression.middleware';

function requestRaw(
  baseUrl: string,
  pathname: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const req = http.request(
      url,
      { method: options.method ?? 'GET', headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function sendJson(res: http.ServerResponse, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  res.end(body);
}

describe('httpCompressionMiddleware', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const middleware = httpCompressionMiddleware();
    server = http.createServer((nodeReq, nodeRes) => {
      const url = new URL(nodeReq.url ?? '/', 'http://127.0.0.1');
      const req = Object.assign(nodeReq, {
        originalUrl: nodeReq.url ?? '/',
        path: url.pathname,
      }) as unknown as Request;
      const res = Object.assign(nodeRes, {
        status(code: number) {
          nodeRes.statusCode = code;
          return res;
        },
      }) as unknown as Response;

      middleware(req, res, () => {
        if (url.pathname === '/large-json') {
          res.setHeader('Vary', 'Origin');
          res.setHeader('ETag', '"strong-etag-1"');
          sendJson(res, {
            items: Array.from({ length: 80 }, (_, idx) => ({ id: idx, text: 'hello-walker-compression' })),
          });
          return;
        }
        if (url.pathname === '/small-json') {
          sendJson(res, { ok: true });
          return;
        }
        if (url.pathname === '/chunked-text') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.write('A'.repeat(600));
          res.write('B'.repeat(600));
          res.end();
          return;
        }
        if (url.pathname === '/svg') {
          const svg = `<svg>${'<circle r="1"/>'.repeat(120)}</svg>`;
          res.setHeader('Content-Type', 'image/svg+xml');
          res.end(svg);
          return;
        }
        if (url.pathname === '/no-transform') {
          res.setHeader('Cache-Control', 'public, no-transform');
          sendJson(res, { payload: 'x'.repeat(2048) });
          return;
        }
        if (url.pathname === '/pre-encoded') {
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Content-Encoding', 'br');
          res.end(Buffer.from('x'.repeat(2048)));
          return;
        }
        if (url.pathname === '/binary') {
          res.setHeader('Content-Type', 'application/octet-stream');
          res.end(Buffer.alloc(2048, 7));
          return;
        }
        if (url.pathname === '/no-content') {
          res.statusCode = 204;
          res.end();
          return;
        }
        if (url.pathname === '/not-modified') {
          res.statusCode = 304;
          res.end();
          return;
        }
        if (url.pathname === '/flushed-early') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.flushHeaders();
          res.write('F'.repeat(1500));
          res.end();
          return;
        }
        if (url.pathname === '/assistant/stream') {
          const sse = openSseStream(res);
          sse.writeEvent('delta', { text: 'S'.repeat(1500) }, 'evt-1');
          sse.close();
          return;
        }
        res.statusCode = 404;
        res.end();
      });
    });

    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('unexpected server address');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('对 >= 1024B 的 JSON/SVG/分块文本启用 gzip 并维护 Vary/ETag/Content-Length', async () => {
    const res = await requestRaw(baseUrl, '/large-json', {
      headers: { 'accept-encoding': 'deflate, gzip;q=0.8' },
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers.vary).toBe('Origin, Accept-Encoding');
    expect(res.headers.etag).toBeUndefined();
    expect(Number(res.headers['content-length'])).toBe(res.body.length);

    const decoded = JSON.parse(zlib.gunzipSync(res.body).toString('utf8')) as { items: unknown[] };
    expect(decoded.items).toHaveLength(80);

    const chunked = await requestRaw(baseUrl, '/chunked-text', {
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(chunked.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(chunked.body).toString('utf8')).toBe('A'.repeat(600) + 'B'.repeat(600));

    const svg = await requestRaw(baseUrl, '/svg', {
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(svg.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(svg.body).toString('utf8')).toContain('<svg>');
  });

  it('跳过小于 1024B、无 gzip、gzip;q=0、HEAD、204/304、no-transform、已编码及二进制响应', async () => {
    const small = await requestRaw(baseUrl, '/small-json', { headers: { 'accept-encoding': 'gzip' } });
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(small.body.toString('utf8'))).toEqual({ ok: true });

    const noAccept = await requestRaw(baseUrl, '/large-json');
    expect(noAccept.headers['content-encoding']).toBeUndefined();

    const qZero = await requestRaw(baseUrl, '/large-json', { headers: { 'accept-encoding': 'gzip;q=0' } });
    expect(qZero.headers['content-encoding']).toBeUndefined();

    const head = await requestRaw(baseUrl, '/large-json', {
      method: 'HEAD',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(head.headers['content-encoding']).toBeUndefined();
    expect(head.body.length).toBe(0);

    const r204 = await requestRaw(baseUrl, '/no-content', { headers: { 'accept-encoding': 'gzip' } });
    expect(r204.status).toBe(204);
    expect(r204.headers['content-encoding']).toBeUndefined();

    const r304 = await requestRaw(baseUrl, '/not-modified', { headers: { 'accept-encoding': 'gzip' } });
    expect(r304.status).toBe(304);
    expect(r304.headers['content-encoding']).toBeUndefined();

    const noTransform = await requestRaw(baseUrl, '/no-transform', { headers: { 'accept-encoding': 'gzip' } });
    expect(noTransform.headers['content-encoding']).toBeUndefined();

    const preEncoded = await requestRaw(baseUrl, '/pre-encoded', { headers: { 'accept-encoding': 'gzip' } });
    expect(preEncoded.headers['content-encoding']).toBe('br');

    const binary = await requestRaw(baseUrl, '/binary', { headers: { 'accept-encoding': 'gzip' } });
    expect(binary.headers['content-encoding']).toBeUndefined();
    expect(binary.body.length).toBe(2048);
  });

  it('SSE 与调用 flushHeaders() 的响应绝不缓冲或压缩', async () => {
    const sse = await requestRaw(baseUrl, '/assistant/stream', {
      method: 'POST',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(sse.status).toBe(200);
    expect(sse.headers['content-type']).toContain('text/event-stream');
    expect(sse.headers['content-encoding']).toBeUndefined();
    expect(sse.body.toString('utf8')).toContain('event: delta');

    const flushed = await requestRaw(baseUrl, '/flushed-early', {
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(flushed.status).toBe(200);
    expect(flushed.headers['content-encoding']).toBeUndefined();
    expect(flushed.body.toString('utf8')).toBe('F'.repeat(1500));
  });
});
