import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Optional,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CLUE_BODY_MAX_LENGTH,
  CLUE_QUOTA_MIN_LENGTH,
  type IntelligentUiBlock,
} from '@walker/shared/assistant';
import { RATE_LIMITS, RATE_WINDOW_MINUTES } from '@walker/shared/ops';
import { getGuestQuota } from '../adapters/prisma-guest-quota.adapter';
import {
  extractClientIpKey,
  resolveOrSetAnonId,
} from '../auth/anon-cookie';
import { CuspnowJwtVerifier, type VerifiedCuspnowUser } from '../auth/cuspnow-jwt.verifier';
import { TurnstileVerifier } from '../auth/turnstile.verifier';
import { ApiError } from '../common/http-error';
import { extractHttpErrorMeta, openSseStream } from '../common/sse';
import { IntakeService, resolveAuthenticatedDailyLimit, type IntakeInput } from './intake.service';

type IntakeRequestBody = {
  body?: string;
  source?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  sessionId?: string;
  visitId?: string;
  clientRequestId?: string;
  turnstileToken?: string;
  'cf-turnstile-response'?: string;
};

function sanitizeHistory(
  raw: IntakeRequestBody['history'],
): Array<{ role: 'user' | 'assistant'; text: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = raw
    .filter(
      (item): item is { role: 'user' | 'assistant'; text: string } =>
        Boolean(item && (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string'),
    )
    .slice(-6)
    .map((item) => ({ role: item.role, text: item.text.trim().slice(0, 260) }))
    .filter((item) => item.text.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

const TELEMETRY_ID_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;

function sanitizeTelemetryId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !TELEMETRY_ID_RE.test(trimmed)) return undefined;
  return trimmed;
}

function toIntakeInput(
  body: IntakeRequestBody,
  anonId: string,
  ipKey: string,
  extra?: {
    authenticatedUser?: VerifiedCuspnowUser | null;
    signal?: AbortSignal;
    onDelta?: (delta: string) => void;
    onStatus?: (text: string) => void;
    onUiBlock?: (block: IntelligentUiBlock) => void;
    onUiRetract?: (id: string) => void;
  },
): IntakeInput {
  const visitId = sanitizeTelemetryId(body.visitId);
  const clientRequestId = sanitizeTelemetryId(body.clientRequestId);
  return {
    body: body.body ?? '',
    source: body.source,
    anonId,
    ipKey,
    history: sanitizeHistory(body.history),
    sessionId:
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined,
    ...(visitId ? { visitId } : {}),
    ...(clientRequestId ? { clientRequestId } : {}),
    ...extra,
  };
}

/** HTTP 薄层：协议进出 → 调用用例，不写领域规则 */
@Controller('intake')
export class IntakeController {
  constructor(
    @Inject(IntakeService) private readonly intake: IntakeService,
    @Optional() @Inject(TurnstileVerifier) private readonly turnstile?: TurnstileVerifier,
    @Optional() @Inject(CuspnowJwtVerifier) private readonly cuspnowAuth?: CuspnowJwtVerifier,
  ) {}

  @Get('config')
  config() {
    return {
      guestQuota: getGuestQuota(),
      authenticatedQuota: resolveAuthenticatedDailyLimit(),
      quotaMinLength: CLUE_QUOTA_MIN_LENGTH,
      maxBodyLength: CLUE_BODY_MAX_LENGTH,
      rateLimit: RATE_LIMITS.guestPerWindow,
      rateWindowMinutes: RATE_WINDOW_MINUTES,
      turnstileSiteKey: this.turnstile?.siteKey() ?? null,
      cuspnowIssuer: this.cuspnowAuth?.issuer() ?? null,
      cuspnowClientId: this.cuspnowAuth?.clientId() ?? null,
      clubOrigin: this.cuspnowAuth?.clubOrigin() ?? null,
    };
  }

  @Post()
  async create(
    @Body() body: IntakeRequestBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
    @Headers('authorization') authHeader?: string,
    @Headers('x-bot-approval-token') botApprovalHeader?: string,
  ) {
    const clientIp = extractClientIpKey(req);
    const authenticatedUser = await this.cuspnowAuth?.verifyAuthorizationHeader(
      authHeader,
      botApprovalHeader,
    );
    if (!authenticatedUser) {
      await this.turnstile?.verify({
        token: body['cf-turnstile-response'] ?? body.turnstileToken,
        clientIp,
        expectedAction: 'intake',
      });
    }
    const anonId = authenticatedUser
      ? `cuspnow:${authenticatedUser.sub}`
      : resolveOrSetAnonId(cookieHeader, res);
    const result = await this.intake.intake(
      toIntakeInput(body, anonId, clientIp, { authenticatedUser }),
    );
    res.status(201);
    return result;
  }

  /** SSE 流式拆解下一步：先校验身份/人机验证并返回真实 HTTP 状态码，通过后再开 SSE 流 */
  @Post('stream')
  async stream(
    @Body() body: IntakeRequestBody,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('cookie') cookieHeader?: string,
    @Headers('authorization') authHeader?: string,
    @Headers('x-bot-approval-token') botApprovalHeader?: string,
  ) {
    const clientIp = extractClientIpKey(req);
    let authenticatedUser: VerifiedCuspnowUser | null = null;
    try {
      authenticatedUser =
        (await this.cuspnowAuth?.verifyAuthorizationHeader(authHeader, botApprovalHeader)) ?? null;
      if (!authenticatedUser) {
        await this.turnstile?.verify({
          token: body['cf-turnstile-response'] ?? body.turnstileToken,
          clientIp,
          expectedAction: 'intake',
        });
      }
    } catch (error) {
      const status = error instanceof ApiError ? error.getStatus() : 403;
      const { code, message } = extractHttpErrorMeta(
        error,
        'turnstile-failed',
        '人机验证未通过，请刷新页面后重试',
      );
      res.status(status).json({ code, message });
      return;
    }
    const anonId = authenticatedUser
      ? `cuspnow:${authenticatedUser.sub}`
      : resolveOrSetAnonId(cookieHeader, res);
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableFinished && !res.writableEnded) controller.abort();
    };
    res.once('close', onClose);

    const sse = openSseStream(res);
    try {
      const result = await this.intake.intake(
        toIntakeInput(body, anonId, clientIp, {
          authenticatedUser,
          signal: controller.signal,
          onStatus: (text) => {
            if (text && !controller.signal.aborted && !sse.isClosed()) {
              sse.writeEvent('status', { type: 'status', text });
            }
          },
          onDelta: (delta) => {
            if (delta && !controller.signal.aborted && !sse.isClosed()) {
              sse.writeEvent('delta', { type: 'delta', delta });
            }
          },
          onUiBlock: (block) => {
            if (!controller.signal.aborted && !sse.isClosed()) {
              sse.writeEvent('ui', { type: 'ui', id: block.id, block });
            }
          },
          onUiRetract: (id) => {
            if (!controller.signal.aborted && !sse.isClosed()) {
              sse.writeEvent('ui-retract', { type: 'ui-retract', id });
            }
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
      res.off('close', onClose);
      sse.close();
    }
  }
}
