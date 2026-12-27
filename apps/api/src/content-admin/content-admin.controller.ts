/**
 * 管理内容 HTTP；AppModule 的 AdminTokenMiddleware 保护所有管理方法。
 * 触发：Admin 只读/人工保存；依赖：ContentAdminService
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Optional,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { ContentDeleteMode } from '@walker/shared/content';
import { ApiError, validationError } from '../common/http-error';
import { ContentLedgerService } from '../content-ledger/content-ledger.service';
import { ContentAdminService } from './content-admin.service';

const DELETE_MODES = new Set<ContentDeleteMode>(['auto', 'local-draft', 'discard-draft', 'remote']);

function parsePositiveVersionParam(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) throw validationError('version-invalid');
  return parsed;
}

@Controller('admin/content')
export class ContentAdminController {
  constructor(
    @Inject(ContentAdminService)
    private readonly content: ContentAdminService,
    @Optional() @Inject(ContentLedgerService)
    private readonly ledgerService?: ContentLedgerService,
  ) {}

  /** 路由顺序硬约束：必须在 @Get(':slug') 之前，否则 '/admin/content/ledger' 会被通配吃掉 */
  @Get('ledger')
  ledger() {
    if (!this.ledgerService) {
      throw new ApiError('content-ledger-unavailable', 503, '内容台账服务暂不可用');
    }
    return this.ledgerService.ledger();
  }

  @Get('export')
  exportDocs(
    @Query('slug') slug?: string,
    @Query('series') series?: string,
    @Query('format') format?: string,
  ) {
    const cleanSlug = typeof slug === 'string' && slug.trim() ? slug.trim() : undefined;
    const cleanSeries = typeof series === 'string' && series.trim() ? series.trim() : undefined;
    const cleanFormat = typeof format === 'string' && format.trim() ? format.trim() : undefined;
    if (cleanFormat && cleanFormat !== 'bundle' && cleanFormat !== 'markdown') {
      throw validationError('format 仅支持 bundle 或 markdown');
    }
    return this.content.exportContent({
      slug: cleanSlug,
      series: cleanSeries,
      format: cleanFormat as 'bundle' | 'markdown' | undefined,
    });
  }

  @Post('import')
  importDocs(@Body() body: unknown) {
    return this.content.importContent(body);
  }

  @Post('series')
  mutateSeries(@Body() body: unknown) {
    return this.content.mutateSeries(body);
  }

  @Get(':slug/history')
  history(@Param('slug') slug: string) {
    return this.content.listVersions(slug);
  }

  @Get(':slug/history/:version')
  versionDetail(@Param('slug') slug: string, @Param('version') version: string) {
    return this.content.getVersion(slug, parsePositiveVersionParam(version));
  }

  @Delete(':slug/history/:version')
  deleteVersionTag(@Param('slug') slug: string, @Param('version') version: string) {
    return this.content.deleteVersionTag(slug, parsePositiveVersionParam(version));
  }

  @Get(':slug/diff/:a/:b')
  versionDiff(
    @Param('slug') slug: string,
    @Param('a') a: string,
    @Param('b') b: string,
  ) {
    return this.content.diffVersions(slug, parsePositiveVersionParam(a), parsePositiveVersionParam(b));
  }

  @Post(':slug/social-shares')
  recordSocialShare(
    @Param('slug') slug: string,
    @Body() body: { channel?: string; angle?: string; note?: string },
  ) {
    return this.content.recordSocialShare(slug, body ?? {});
  }

  @Get(':slug/translations')
  listTranslations(@Param('slug') slug: string) {
    return this.content.listTranslations(slug);
  }

  @Get(':slug/translations/:locale')
  getTranslation(@Param('slug') slug: string, @Param('locale') locale: string) {
    return this.content.getTranslation(slug, locale);
  }

  @Put(':slug/translations/:locale')
  saveTranslation(
    @Param('slug') slug: string,
    @Param('locale') locale: string,
    @Body() body: { raw?: string; expectedHash?: unknown },
  ) {
    if (
      !Object.prototype.hasOwnProperty.call(body ?? {}, 'expectedHash') ||
      (body.expectedHash !== null && typeof body.expectedHash !== 'string')
    ) {
      throw validationError('保存译文必须提供 expectedHash；新建时传 null');
    }
    return this.content.saveTranslation(
      slug,
      locale,
      typeof body.raw === 'string' ? body.raw : '',
      body.expectedHash as string | null,
    );
  }

  @Post(':slug/translations/:locale/publish')
  publishTranslation(
    @Param('slug') slug: string,
    @Param('locale') locale: string,
    @Body() body: { confirm?: unknown },
  ) {
    return this.content.publishTranslation(slug, locale, body);
  }

  @Delete(':slug/translations/:locale')
  deleteTranslation(
    @Param('slug') slug: string,
    @Param('locale') locale: string,
    @Body() body: { confirm?: unknown },
  ) {
    return this.content.deleteTranslation(slug, locale, body);
  }

  @Get(':slug')
  get(@Param('slug') slug: string) {
    return this.content.get(slug);
  }

  @Put(':slug')
  save(@Param('slug') slug: string, @Body() body: { raw?: string; expectedHash?: unknown }) {
    if (!Object.prototype.hasOwnProperty.call(body ?? {}, 'expectedHash') ||
        (body.expectedHash !== null && typeof body.expectedHash !== 'string')) {
      throw validationError('保存正文必须提供 expectedHash；新建时传 null');
    }
    return this.content.save(slug, typeof body.raw === 'string' ? body.raw : '', body.expectedHash as string | null);
  }

  @Delete(':slug')
  delete(@Param('slug') slug: string, @Query('mode') mode?: string) {
    const resolved: ContentDeleteMode = !mode || !mode.trim() ? 'auto' : (mode.trim() as ContentDeleteMode);
    if (!DELETE_MODES.has(resolved)) throw validationError('invalid-delete-mode');
    return this.content.deleteDoc(slug, resolved);
  }
}
