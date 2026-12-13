/**
 * 运营设置：对象存储配置 HTTP 薄层（全量管理鉴权；DELETE 为 L3 fail-closed）。
 */
import { Body, Controller, Delete, Get, Inject, Post, Put } from '@nestjs/common';
import { validationError } from '../common/http-error';
import { MediaService } from './media.service';

@Controller('ops/media-storage')
export class MediaStorageController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}

  @Get()
  read() {
    return this.media.readStorageConfig();
  }

  @Put()
  save(@Body() body: unknown) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw validationError('媒体存储配置请求格式不正确');
    }
    const record = body as Record<string, unknown>;
    const allowed = ['endpoint', 'region', 'bucket', 'publicBaseUrl', 'accessKeyId', 'secretAccessKey'];
    if (Object.keys(record).some((key) => !allowed.includes(key))) {
      throw validationError('请求包含未知字段');
    }
    return this.media.saveStorageConfig({
      endpoint: typeof record.endpoint === 'string' ? record.endpoint : '',
      region: typeof record.region === 'string' ? record.region : undefined,
      bucket: typeof record.bucket === 'string' ? record.bucket : '',
      publicBaseUrl: typeof record.publicBaseUrl === 'string' ? record.publicBaseUrl : '',
      accessKeyId: typeof record.accessKeyId === 'string' ? record.accessKeyId : '',
      secretAccessKey: typeof record.secretAccessKey === 'string' ? record.secretAccessKey : undefined,
    });
  }

  @Delete()
  clear(@Body() body: unknown) {
    const confirm =
      typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>).confirm
        : undefined;
    return this.media.clearStorageConfig(confirm);
  }

  @Post('test')
  test() {
    return this.media.testStorageConfig();
  }
}
