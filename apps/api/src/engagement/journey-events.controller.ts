import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { JourneyBatchResponse } from '@walker/shared/ops';
import { extractClientIpKey, resolveOrSetAnonId } from '../auth/anon-cookie';
import { JourneyEventsService } from './journey-events.service';

@Controller('journey-events')
export class JourneyEventsController {
  constructor(
    @Inject(JourneyEventsService)
    private readonly journeyEvents: JourneyEventsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  ingest(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('cookie') cookieHeader?: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<JourneyBatchResponse> {
    const anonId = resolveOrSetAnonId(cookieHeader, res);
    res.setHeader('Cache-Control', 'private, no-store');
    return this.journeyEvents.ingest({
      anonId,
      ipKey: extractClientIpKey(req),
      userAgent,
      body,
    });
  }
}
