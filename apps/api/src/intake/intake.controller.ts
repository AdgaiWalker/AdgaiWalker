import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CLUE_QUOTA_MIN_LENGTH,
  RATE_LIMITS,
  RATE_WINDOW_MINUTES,
  type IntakeStreamEvent,
} from '@walker/shared';
import { getGuestQuota } from '../adapters/prisma-guest-quota.adapter';
import {
  extractClientIpKey,
  resolveOrSetAnonId,
} from '../auth/anon-cookie';
import { IntakeService } from './intake.service';

/** HTTP 薄层：协议进出 → 调用用例，不写领域规则 */
@Controller('intake')
export class IntakeController {
  constructor(
    @Inject(IntakeService) private readonly intake: IntakeService,
  ) {}

  @Get('config')
  config() {
    return {
      guestQuota: getGuestQuota(),
      quotaMinLength: CLUE_QUOTA_MIN_LENGTH,
      rateLimit: RATE_LIMITS.guestPerWindow,
      rateWindowMinutes: RATE_WINDOW_MINUTES,
    };
  }

  @Post()
  async create(
    @Body()
    body: {
      body?: string;
      source?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      sessionId?: string;
    },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    const ipKey = extractClientIpKey(req);
    const result = await this.intake.intake({
      body: body.body ?? '',
      source: body.source,
      anonId,
      ipKey,
      isAuthenticated: false,
      history: Array.isArray(body.history) ? body.history : undefined,
      sessionId: typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined,
    });
    res.status(201);
    return result;
  }

  /** SSE 流式拆解下一步：delta* → done | error */
  @Post('stream')
  async stream(
    @Body()
    body: {
      body?: string;
      source?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      sessionId?: string;
    },
    @Req() req: Request,
    @Res() res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    const ipKey = extractClientIpKey(req);
    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const send = (event: IntakeStreamEvent) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      const flushable = res as Response & { flush?: () => void };
      flushable.flush?.();
    };

    try {
      const result = await this.intake.intake({
        body: body.body ?? '',
        source: body.source,
        anonId,
        ipKey,
        isAuthenticated: false,
        history: Array.isArray(body.history) ? body.history : undefined,
        sessionId:
          typeof body.sessionId === 'string' && body.sessionId.trim()
            ? body.sessionId.trim()
            : undefined,
        signal: controller.signal,
        onDelta: (delta) => {
          if (delta) send({ type: 'delta', delta });
        },
      });
      if (!controller.signal.aborted) {
        send({ type: 'done', result });
      }
    } catch (error) {
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
      const response = error instanceof HttpException ? error.getResponse() : null;
      const record =
        typeof response === 'object' && response !== null
          ? (response as Record<string, unknown>)
          : null;
      const code =
        typeof record?.code === 'string' ? record.code : 'intake-stream-failed';
      const message =
        typeof record?.message === 'string'
          ? record.message
          : '暂时无法整理下一步，请稍后再试。';
      send({ type: 'error', code, message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }
}
