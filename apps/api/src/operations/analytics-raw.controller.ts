import { Controller, Get, Inject, Query } from '@nestjs/common';
import type { AnalyticsRawResponse } from '@walker/shared/ops';
import { AnalyticsRawService, parseAnalyticsRawQuery } from './analytics-raw.service';

/**
 * 原始分析数据只读导出（管理鉴权内，不进公网白名单）。
 * 受 AdminTokenMiddleware + SameOriginMiddleware + AdminRequestLogMiddleware 保护。
 */
@Controller('ops/analytics')
export class AnalyticsRawController {
  constructor(
    @Inject(AnalyticsRawService)
    private readonly analyticsRaw: AnalyticsRawService,
  ) {}

  @Get('raw')
  exportRaw(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('includeDebug') includeDebug?: string,
  ): Promise<AnalyticsRawResponse> {
    const parsed = parseAnalyticsRawQuery({ days, from, to, includeDebug });
    return this.analyticsRaw.exportRaw(parsed);
  }
}
