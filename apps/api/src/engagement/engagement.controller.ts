import { Body, Controller, Get, Inject, Post, Query } from '@nestjs/common';
import { EngagementService } from './engagement.service';

@Controller()
export class EngagementController {
  constructor(
    @Inject(EngagementService)
    private readonly engagement: EngagementService,
  ) {}

  @Get('likes')
  getLikes(@Query('path') path?: string) {
    return this.engagement.getLikes(path ?? '');
  }

  @Post('likes')
  like(@Body() body: { path?: string }) {
    return this.engagement.incrementLike(body.path ?? '');
  }

  @Post('content-feedback')
  submitFeedback(
    @Body() body: { contentId?: string; signal?: string; note?: string; source?: string },
  ) {
    return this.engagement.submitFeedback({
      contentId: body.contentId ?? '',
      signal: body.signal ?? '',
      note: body.note,
      source: body.source,
    });
  }

  @Post('search-events')
  async recordSearch(
    @Body() body: { query?: string; hadResults?: boolean },
  ): Promise<{ ok: true }> {
    if (body.hadResults === false) {
      await this.engagement.recordSearchMiss(body.query);
    }
    return { ok: true };
  }
}
