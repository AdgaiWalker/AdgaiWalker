import { Inject, Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { ADMIN_BACKGROUND_POLL_HEADER, isBackgroundAdminRequest } from './admin-background-request';

/** Records the HTTP step, never its URL query, headers, body or response. */
@Injectable()
export class AdminRequestLogMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AdminRequestLogMiddleware.name);
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    // Background refreshes are transport housekeeping, not owner actions.
    // Never trust the marker for a mutating route; preflight is a read-only POST.
    // 判据与运行监控共用一份实现（auth/admin-background-request.ts）。
    if (
      isBackgroundAdminRequest({
        marker: req.header(ADMIN_BACKGROUND_POLL_HEADER),
        method: req.method,
        path: (req.originalUrl ?? `${req.baseUrl ?? ''}${req.path ?? ''}`).split('?')[0],
      })
    ) {
      next();
      return;
    }
    const id = randomUUID();
    const started = performance.now();
    try {
      // A durable STARTED row exists before the handler runs. A crashed process
      // leaves an honest unfinished attempt rather than inventing a success.
      await this.prisma.requireClient().adminRequestLog.create({
        data: { id, actor: process.env.WALKER_ADMIN_TOKEN ? 'owner' : 'local-dev', method: req.method, path: '[pending]' },
      });
    } catch (error) {
      this.logger.error('Cannot start admin request log', error instanceof Error ? error.stack : String(error));
      res.status(503).json({ code: 'admin-log-unavailable', message: '后台日志不可写，操作未执行' });
      return;
    }
    let finalized = false;
    const finalize = (aborted: boolean): void => {
      if (finalized) return;
      finalized = true;
      const route = req.route?.path;
      // Express route patterns contain parameter names, never their values.
      const path = typeof route === 'string'
        ? `${req.baseUrl ?? ''}${route}`
        : (aborted ? '[aborted]' : '[unmatched]');
      const statusCode = aborted ? (res.statusCode >= 400 ? res.statusCode : 499) : res.statusCode;
      try {
        void Promise.resolve(
          this.prisma.requireClient().adminRequestLog.update({
            where: { id },
            data: { path, statusCode, durationMs: Math.max(0, Math.round(performance.now() - started)) },
          }),
        ).catch((error: unknown) =>
          this.logger.error('Cannot finish admin request log', error instanceof Error ? error.stack : String(error)),
        );
      } catch (error) {
        this.logger.error('Cannot finish admin request log', error instanceof Error ? error.stack : String(error));
      }
    };
    res.once('finish', () => finalize(false));
    res.once('close', () => finalize(true));
    next();
  }
}
