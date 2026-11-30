import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { assistantStreamEventId, type AssistantStreamEvent } from '@walker/shared';
import { newId } from '../common/ids';
import { extractHttpErrorMeta, openSseStream } from '../common/sse';
import {
  extractClientIpKey,
  resolveOrSetAnonId,
} from '../auth/anon-cookie';
import { REQUEST_KEY_RE } from './assistant-common';
import {
  PublicAssistantService,
  type PublicAssistantAskInput,
} from './public-assistant.service';

type AssistantAskRequestBody = {
  body?: string;
  source?: string;
  sessionId?: string | null;
  requestKey?: string | null;
  conversationId?: string | null;
  placementKey?: string | null;
  scopeSlug?: string | null;
  memberKey?: string | null;
  deploymentGeneration?: number | null;
};

function toPublicAskInput(
  body: AssistantAskRequestBody,
  anonId: string,
  ipKey: string,
  extra: { source: string; requestId?: string },
): PublicAssistantAskInput {
  return {
    body: body.body ?? '',
    source: body.source ?? extra.source,
    anonId,
    ipKey,
    sessionId: body.sessionId ?? null,
    requestKey: body.requestKey ?? null,
    ...(extra.requestId ? { requestId: extra.requestId } : {}),
    conversationId: body.conversationId ?? null,
    placementKey: body.placementKey ?? null,
    scopeSlug: body.scopeSlug ?? null,
    memberKey: body.memberKey ?? null,
    deploymentGeneration: body.deploymentGeneration ?? null,
  };
}

/** HTTP 薄层：协议进出 → 调用用例，不写领域规则 */
@Controller('assistant')
export class AssistantController {
  constructor(
    @Inject(PublicAssistantService) private readonly publicAssistant: PublicAssistantService,
  ) {}

  @Get('placements/:placementKey/:scopeSlug')
  publicPlacement(
    @Param('placementKey') placementKey: string,
    @Param('scopeSlug') scopeSlug: string,
  ) {
    return this.publicAssistant.placementManifest(placementKey, scopeSlug);
  }

  @Post('events')
  recordInteraction(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    res.setHeader('Cache-Control', 'private, no-store');
    return this.publicAssistant.recordInteraction(anonId, extractClientIpKey(req), body);
  }

  @Get('conversations/:placementKey/:scopeSlug')
  publicConversationHistory(
    @Param('placementKey') placementKey: string,
    @Param('scopeSlug') scopeSlug: string,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    res.setHeader('Cache-Control', 'private, no-store');
    return this.publicAssistant.conversationHistory(anonId, placementKey, scopeSlug);
  }

  @Post('conversations/:placementKey/:scopeSlug/stop')
  stopPublicMessage(
    @Param('placementKey') placementKey: string,
    @Param('scopeSlug') scopeSlug: string,
    @Body() body: { messageId?: string },
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    res.setHeader('Cache-Control', 'private, no-store');
    return this.publicAssistant.stopMessage(anonId, placementKey, scopeSlug, body.messageId ?? '');
  }

  @Post()
  async ask(
    @Body() body: AssistantAskRequestBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    const result = await this.publicAssistant.ask(
      toPublicAskInput(body, anonId, extractClientIpKey(req), { source: body.source ?? 'assistant-panel' }),
    );
    res.status(201);
    if (result.conversationId) {
      res.once('finish', () => { void this.publicAssistant.markSent(anonId, result.messageId); });
      res.once('close', () => {
        if (!res.writableFinished) void this.publicAssistant.markUnknown(anonId, result.messageId);
      });
    }
    return result;
  }

  @Post('messages/:messageId/ack')
  async acknowledgeMessage(
    @Param('messageId') messageId: string,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    return this.publicAssistant.acknowledgeMessage(anonId, messageId);
  }

  /** 管理侧问题池：倒序列表（转题苗由 admin 人工触发） */
  @Get('runs')
  async runs(@Query('limit') limit?: string) {
    const n = limit ? Number(limit) : 50;
    return this.publicAssistant.listRuns(Number.isFinite(n) ? n : 50);
  }

  /** 流式问答 SSE v2：accepted → delta* → done；错误使用同一稳定消息身份。 */
  @Post('stream')
  async stream(
    @Body() body: AssistantAskRequestBody,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('cookie') cookieHeader?: string,
  ) {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    const requestId = typeof body.requestKey === 'string' && REQUEST_KEY_RE.test(body.requestKey)
      ? body.requestKey
      : newId();
    let messageId = requestId;
    let attemptId = requestId;
    let runId: string | null = null;
    let sequence = -1;
    let doneFrameSent = false;
    const sse = openSseStream(res);
    const send = (event: AssistantStreamEvent) => { sse.writeEvent(event.type, event, event.eventId); };
    try {
      const result = await this.publicAssistant.askStream(
        toPublicAskInput(body, anonId, extractClientIpKey(req), { source: 'assistant-stream', requestId }),
        {
          accepted: (event) => { messageId = event.messageId; attemptId = event.attemptId; runId = event.runId; sequence = event.sequence; send(event); },
          delta: (event) => { runId = event.runId; sequence = event.sequence; send(event); },
          done: (event) => { runId = event.runId; sequence = event.sequence; send(event); doneFrameSent = true; },
          error: (event) => { runId = event.runId; sequence = event.sequence; send(event); },
        },
      );
      if (result.conversationId && doneFrameSent && !sse.isClosed()) {
        await this.publicAssistant.markSent(anonId, result.messageId);
        if (sse.isClosed()) {
          await this.publicAssistant.markUnknown(anonId, result.messageId);
        } else {
          res.once('close', () => {
            if (!res.writableFinished) void this.publicAssistant.markUnknown(anonId, result.messageId);
          });
        }
      } else if (result.conversationId) {
        await this.publicAssistant.markUnknown(anonId, result.messageId);
      }
    } catch (error) {
      console.error('[assistant.controller stream error]', error);
      sequence += 1;
      if (sse.isClosed()) return;
      const rawMeta = extractHttpErrorMeta(error, 'assistant-stream-failed', '');
      const code = rawMeta.code === 'placement-generation-conflict' || rawMeta.code === 'placement-member-unavailable'
        ? rawMeta.code
        : 'assistant-stream-failed';
      send({
        version: 2,
        type: 'error',
        eventId: assistantStreamEventId(messageId, sequence),
        requestId,
        messageId,
        attemptId,
        runId,
        sequence,
        code,
        message: code === 'assistant-stream-failed' ? '本次请求无法处理，请稍后重试。' : '公开成员列表已更新，请刷新后重试。',
      });
    } finally {
      sse.close();
    }
  }
}
