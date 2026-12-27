/**
 * 管理端富媒体上传与预览 HTTP 薄层（全量位于 AdminTokenMiddleware + SameOriginMiddleware 保护之下）。
 */
import { Body, Controller, Get, HttpStatus, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { MEDIA_MAX_LOCAL_IMAGE_BYTES } from '@walker/shared/media';
import { ApiError, validationError } from '../common/http-error';
import { MediaService } from './media.service';

async function readBinaryBody(req: Request, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) {
      throw new ApiError(
        'media-too-large',
        HttpStatus.PAYLOAD_TOO_LARGE,
        `本地图片单张上限 ${Math.round(maxBytes / (1024 * 1024))} MB`,
      );
    }
    return req.body;
  }
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (Buffer.isBuffer(rawBody) && rawBody.length > 0) {
    if (rawBody.length > maxBytes) {
      throw new ApiError(
        'media-too-large',
        HttpStatus.PAYLOAD_TOO_LARGE,
        `本地图片单张上限 ${Math.round(maxBytes / (1024 * 1024))} MB`,
      );
    }
    return rawBody;
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.pause();
        fail(
          new ApiError(
            'media-too-large',
            HttpStatus.PAYLOAD_TOO_LARGE,
            `本地图片单张上限 ${Math.round(maxBytes / (1024 * 1024))} MB`,
          ),
        );
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on('error', (err) => fail(err));
  });
}

@Controller('admin/media')
export class MediaController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}

  @Post('upload')
  async uploadLocal(@Req() req: Request) {
    const bytes = await readBinaryBody(req, MEDIA_MAX_LOCAL_IMAGE_BYTES);
    return this.media.uploadLocalImage(bytes);
  }

  @Get('local/:filename')
  async getLocal(@Param('filename') filename: string, @Res() res: Response) {
    const result = await this.media.readLocalMedia(filename);
    res.setHeader('Content-Type', result.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(result.bytes);
  }

  @Post('presign')
  presign(@Body() body: unknown) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw validationError('预签名请求格式不正确');
    }
    const record = body as Record<string, unknown>;
    const allowed = ['kind', 'sha256', 'mime', 'bytes'];
    if (Object.keys(record).some((key) => !allowed.includes(key))) {
      throw validationError('请求包含未知字段');
    }
    return this.media.presignUpload({
      kind: record.kind as 'image' | 'video' | 'poster',
      sha256: typeof record.sha256 === 'string' ? record.sha256 : '',
      mime: typeof record.mime === 'string' ? record.mime : '',
      bytes: typeof record.bytes === 'number' ? record.bytes : Number(record.bytes),
    });
  }
}
