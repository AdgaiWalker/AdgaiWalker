import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** 解析允许的来源主机集合：WALKER_PUBLIC_ORIGINS 逗号分隔（生产配 www.iwalk.pro 等）。 */
export function allowedOriginHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.WALKER_PUBLIC_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const STRICT_ORIGIN_PATHS = new Set([
  '/intake',
  '/intake/stream',
  '/assistant',
  '/assistant/stream',
]);

function normalizeRequestPath(req: Request): string {
  const raw = (req.originalUrl ?? req.url ?? req.path ?? '').split('?')[0] ?? '';
  return raw.replace(/\/+$/, '') || '/';
}

/**
 * 所有变更请求的同源校验（CSRF 与反代脚本防线）：
 * - 生产环境（或 WALKER_REQUIRE_ORIGIN=1）下，公开 AI 写接口拒绝无 Origin/Referer 的直连脚本；
 * - 其余路径无 Origin/Referer（如 webhook、后台脚本）放行；
 * - Origin/Referer 的 host 与请求 Host 相同（同源）或在白名单内放行；
 * - 其余跨站来源一律 403。
 */
@Injectable()
export class SameOriginMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) return next();
    const header = req.headers.origin ?? req.headers.referer;
    if (!header) {
      const requireOrigin =
        process.env.NODE_ENV === 'production' || process.env.WALKER_REQUIRE_ORIGIN === '1';
      if (requireOrigin && STRICT_ORIGIN_PATHS.has(normalizeRequestPath(req))) {
        res.status(403).json({ code: 'origin-required', message: '请通过本站页面发起请求' });
        return;
      }
      return next();
    }
    const value = Array.isArray(header) ? header[0] : header;
    try {
      const originHost = new URL(value).host;
      if (originHost === req.headers.host || allowedOriginHosts().includes(originHost)) return next();
    } catch {
      /* 非法 Origin 一律拒绝 */
    }
    res.status(403).json({ code: 'origin-denied', message: '跨站请求被拒绝' });
  }
}
