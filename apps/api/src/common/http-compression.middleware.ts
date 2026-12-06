import zlib from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

const MIN_COMPRESS_BYTES = 1024;

function headerText(value: number | string | string[] | undefined): string {
  if (value === undefined) return '';
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function acceptsGzip(acceptEncoding: string | string[] | undefined): boolean {
  const raw = headerText(acceptEncoding);
  if (!raw) return false;
  for (const part of raw.split(',')) {
    const [tokenRaw, ...params] = part.split(';');
    const token = tokenRaw?.trim().toLowerCase();
    if (token !== 'gzip') continue;
    let qZero = false;
    for (const param of params) {
      const [key, val] = param.split('=');
      if (key?.trim().toLowerCase() === 'q' && val !== undefined) {
        const parsed = Number(val.trim());
        if (!Number.isNaN(parsed) && parsed <= 0) {
          qZero = true;
        }
      }
    }
    if (!qZero) return true;
  }
  return false;
}

function isSseRequestPath(req: Request): boolean {
  const rawUrl = req.originalUrl || req.url || req.path || '';
  const pathname = rawUrl.split('?')[0] ?? '';
  return pathname === '/stream' || pathname.endsWith('/stream');
}

function isCompressibleResponse(res: Response): boolean {
  const status = res.statusCode;
  if (status === 204 || status === 304 || (status >= 100 && status < 200)) {
    return false;
  }
  if (res.getHeader('content-encoding')) return false;
  const cacheControl = headerText(res.getHeader('cache-control'));
  if (/\bno-transform\b/i.test(cacheControl)) return false;

  const contentType = headerText(res.getHeader('content-type'));
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mediaType || mediaType === 'text/event-stream') return false;

  return (
    mediaType === 'application/json' ||
    mediaType.endsWith('+json') ||
    mediaType.startsWith('text/') ||
    mediaType === 'application/javascript' ||
    mediaType === 'image/svg+xml' ||
    mediaType === 'application/xml'
  );
}

function appendVary(res: Response, headerName: string): void {
  const current = res.getHeader('vary');
  if (!current) {
    res.setHeader('Vary', headerName);
    return;
  }
  const items = (Array.isArray(current) ? current : [String(current)])
    .flatMap((entry) => String(entry).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.some((item) => item === '*' || item.toLowerCase() === headerName.toLowerCase())) {
    return;
  }
  res.setHeader('Vary', [...items, headerName].join(', '));
}

function toBuffer(chunk: unknown, encoding?: BufferEncoding): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk), encoding ?? 'utf8');
}

/**
 * 零依赖 HTTP Gzip 压缩中间件：
 * - 仅压缩 >= 1024B 的可压缩文本/JSON 响应
 * - SSE（text/event-stream、/stream 路径或调用 res.flushHeaders()）立即直通零缓冲
 */
export function httpCompressionMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method?.toUpperCase() === 'HEAD') {
      next();
      return;
    }
    if (!acceptsGzip(req.headers['accept-encoding']) || isSseRequestPath(req)) {
      next();
      return;
    }

    const origWrite = res.write.bind(res) as (...args: unknown[]) => boolean;
    const origEnd = res.end.bind(res) as (...args: unknown[]) => Response;
    const hasFlushHeaders = typeof res.flushHeaders === 'function';
    const origFlushHeaders = hasFlushHeaders ? res.flushHeaders.bind(res) : null;
    const hasWriteHead = typeof res.writeHead === 'function';
    const origWriteHead = hasWriteHead ? (res.writeHead.bind(res) as (...args: unknown[]) => Response) : null;

    let bypassed = false;
    let ended = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const restore = () => {
      res.write = origWrite as Response['write'];
      res.end = origEnd as Response['end'];
      if (origFlushHeaders) res.flushHeaders = origFlushHeaders as Response['flushHeaders'];
      if (origWriteHead) res.writeHead = origWriteHead as Response['writeHead'];
    };

    const bypassAndFlush = () => {
      if (bypassed) return;
      bypassed = true;
      restore();
      if (chunks.length > 0) {
        for (const buffered of chunks) {
          origWrite(buffered);
        }
        chunks.length = 0;
      }
    };

    if (origFlushHeaders) {
      res.flushHeaders = () => {
        if (!ended) bypassAndFlush();
        origFlushHeaders();
      };
    }

    if (origWriteHead) {
      res.writeHead = ((...args: unknown[]) => {
        bypassAndFlush();
        return origWriteHead(...args);
      }) as Response['writeHead'];
    }

    res.write = ((
      chunk: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void,
    ): boolean => {
      if (bypassed || ended) {
        return origWrite(chunk, encodingOrCb, cb);
      }
      if (res.headersSent || !isCompressibleResponse(res)) {
        bypassAndFlush();
        return origWrite(chunk, encodingOrCb, cb);
      }
      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      if (chunk !== undefined && chunk !== null) {
        const buf = toBuffer(chunk, encoding);
        chunks.push(buf);
        totalBytes += buf.length;
      }
      if (typeof callback === 'function') callback();
      return true;
    }) as Response['write'];

    res.end = ((
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void,
    ): Response => {
      const hasFirstCb = typeof chunkOrCb === 'function';
      const chunk = hasFirstCb ? undefined : chunkOrCb;
      const encoding = !hasFirstCb && typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      const callback = hasFirstCb
        ? (chunkOrCb as () => void)
        : typeof encodingOrCb === 'function'
          ? encodingOrCb
          : cb;

      if (ended) {
        return origEnd(chunkOrCb, encodingOrCb, cb);
      }
      ended = true;

      if (bypassed || res.headersSent) {
        bypassAndFlush();
        return origEnd(chunkOrCb, encodingOrCb, cb);
      }

      if (chunk !== undefined && chunk !== null) {
        const buf = toBuffer(chunk, encoding);
        chunks.push(buf);
        totalBytes += buf.length;
      }

      if (!isCompressibleResponse(res) || totalBytes < MIN_COMPRESS_BYTES) {
        bypassed = true;
        restore();
        if (chunks.length === 0) return origEnd(callback);
        if (chunks.length === 1) {
          const single = chunks[0];
          chunks.length = 0;
          return origEnd(single, callback);
        }
        const combined = Buffer.concat(chunks);
        chunks.length = 0;
        return origEnd(combined, callback);
      }

      const raw = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
      chunks.length = 0;

      zlib.gzip(raw, (err, compressed) => {
        restore();
        if (res.destroyed || res.writableEnded) return;
        if (err) {
          origEnd(raw, callback);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        appendVary(res, 'Accept-Encoding');
        res.removeHeader('Content-Length');
        res.removeHeader('ETag');
        res.setHeader('Content-Length', String(compressed.length));
        origEnd(compressed, callback);
      });
      return res;
    }) as Response['end'];

    next();
  };
}
