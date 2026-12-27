import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CLUE_QUOTA_MIN_LENGTH } from '@walker/shared/assistant';
import { RATE_LIMITS, RATE_WINDOW_MINUTES } from '@walker/shared/ops';
import { getGuestQuota } from '../adapters/prisma-guest-quota.adapter';
import {
  extractClientIpKey,
  resolveOrSetAnonId,
} from '../auth/anon-cookie';
import { extractHttpErrorMeta, openSseStream } from '../common/sse';
import { IntakeService, type IntakeInput } from './intake.service';

type IntakeRequestBody = {
  body?: string;
  source?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string;
};

function toIntakeInput(
  body: IntakeRequestBody,
  anonId: string,
  ipKey: string,
  extra?: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): IntakeInput {
  return {
    body: body.body ?? '',
    source: body.source,
    anonId,
    ipKey,
    history: Array.isArray(body.history) ? body.history : undefined,
    sessionId:
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined,
    ...extra,
  };
}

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
    @Body() body: IntakeRequestBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    const result = await this.intake.intake(toIntakeInput(body, anonId, extractClientIpKey(req)));
    res.status(201);
    return result;
  }

  /** SSE 流式拆解下一步：delta* → done | error */
  @Post('stream')
  async stream(
    @Body() body: IntakeRequestBody,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) controller.abort();
    };
    req.on('close', onClose);

    const sse = openSseStream(res);
    try {
      const result = await this.intake.intake(
        toIntakeInput(body, anonId, extractClientIpKey(req), {
          signal: controller.signal,
          onDelta: (delta) => {
            if (delta) sse.writeEvent('delta', { type: 'delta', delta });
          },
        }),
      );
      if (!controller.signal.aborted) {
        sse.writeEvent('done', { type: 'done', result });
      }
    } catch (error) {
      if (controller.signal.aborted || sse.isClosed()) return;
      const { code, message } = extractHttpErrorMeta(
        error,
        'intake-stream-failed',
        '暂时无法整理下一步，请稍后再试。',
      );
      sse.writeEvent('error', { type: 'error', code, message });
    } finally {
      req.off('close', onClose);
      sse.close();
    }
  }
}
