/**
 * 富媒体领域服务：
 * 1) 对象存储（R2 / S3 兼容）配置读取、校验保存、L3 清除与真实 HEAD Bucket 连通测试；
 * 2) 零配置本地图片模式：二进制魔数校验 -> SHA-256 内容寻址落盘 public/uploads/media/<hash>.<ext>；
 * 3) 管理端鉴权图片读取（支持磁盘 + sparse-checkout Git HEAD 兜底）；
 * 4) 对象存储直传预签名（浏览器直传 R2，零大视频流量穿 API）。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import {
  LOCAL_MEDIA_FILENAME_RE,
  LOCAL_MEDIA_URL_PREFIX,
  MEDIA_MAX_LOCAL_IMAGE_BYTES,
  MEDIA_MAX_REMOTE_IMAGE_BYTES,
  MEDIA_MAX_REMOTE_VIDEO_BYTES,
  sniffMediaMagicBytes,
  type MediaPresignRequest,
  type MediaPresignResponse,
  type MediaStorageConfigInput,
  type MediaStorageConfigView,
  type MediaStorageTestResult,
  type MediaUploadResult,
} from '@walker/shared/media';
import { resolveContentRepoRoot } from '../adapters/content-log-dir';
import { FsMediaStorageConfig } from '../adapters/fs-media-storage-config';
import { gitSpawnBuf, gitTry } from '../adapters/git-plumbing-core';
import {
  createPresignedPutUrl,
  createSignedHeadBucketRequest,
  createSignedHeadObjectRequest,
} from '../adapters/s3-sigv4';
import { atomicWriteFile } from '../common/fs-atomic';
import { ApiError, validationError } from '../common/http-error';

const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION_RE = /^[a-z0-9-]{1,32}$/i;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const PROBE_TIMEOUT_MS = 10_000;
const DEDUPE_HEAD_TIMEOUT_MS = 2_500;
const PRESIGN_EXPIRES_SEC = 600;

const IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/webp': '.webp',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/avif': '.avif',
};

const VIDEO_MIME_TO_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

function normalizeSafeStorageUrl(raw: string, label: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw validationError(`${label} 格式不正确，需要完整的 https:// 地址`);
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw validationError(`${label} 必须使用 https:// 协议`);
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw validationError(`${label} 不能包含查询参数、锚点或内嵌凭据`);
  }
  return trimmed.replace(/\/+$/, '');
}

@Injectable()
export class MediaService {
  private readonly repoRootResolver: () => string | null;

  constructor(
    @Inject(FsMediaStorageConfig) private readonly storage: FsMediaStorageConfig,
    @Optional() repoRootResolver?: () => string | null,
  ) {
    this.repoRootResolver = repoRootResolver ?? resolveContentRepoRoot;
  }

  readStorageConfig(): MediaStorageConfigView {
    return this.storage.toView();
  }

  saveStorageConfig(input: MediaStorageConfigInput): MediaStorageConfigView {
    const endpoint = normalizeSafeStorageUrl(input.endpoint ?? '', 'Endpoint');
    const publicBaseUrl = normalizeSafeStorageUrl(input.publicBaseUrl ?? '', '公开访问域名');
    const bucket = (input.bucket ?? '').trim();
    if (!BUCKET_NAME_RE.test(bucket)) {
      throw validationError('Bucket 名称格式不正确（仅允许小写字母、数字、点或短横线，3-63 位）');
    }
    const region = (input.region ?? '').trim() || 'auto';
    if (!REGION_RE.test(region)) {
      throw validationError('Region 格式不正确（如 R2 请填 auto）');
    }
    const accessKeyId = (input.accessKeyId ?? '').trim();
    if (!accessKeyId || accessKeyId.length > 128 || /\s/.test(accessKeyId)) {
      throw validationError('Access Key ID 不能为空且不能包含空白字符');
    }

    const incomingSecret = typeof input.secretAccessKey === 'string' ? input.secretAccessKey.trim() : '';
    const existingSecret = this.storage.read()?.secretAccessKey ?? '';
    const secretAccessKey = incomingSecret || existingSecret;
    if (!secretAccessKey) {
      throw validationError('首次配置对象存储需要填写 Secret Access Key');
    }

    this.storage.write({
      endpoint,
      region,
      bucket,
      publicBaseUrl,
      accessKeyId,
      secretAccessKey,
    });
    return this.storage.toView();
  }

  /** L3 破坏性操作：必须显式 confirm === true，否则 fail-closed 400。 */
  clearStorageConfig(confirm: unknown): MediaStorageConfigView {
    if (confirm !== true) {
      throw validationError('清除对象存储配置需要 confirm: true 确认');
    }
    this.storage.clear();
    return this.storage.toView();
  }

  async testStorageConfig(fetchImpl: typeof fetch = fetch): Promise<MediaStorageTestResult> {
    const cfg = this.storage.read();
    if (!cfg) {
      const repoRoot = this.repoRootResolver();
      if (!repoRoot) {
        return {
          ok: false,
          mode: 'local',
          latencyMs: 0,
          detail: '本地内容仓库根目录不可用，请检查配置',
        };
      }
      return {
        ok: true,
        mode: 'local',
        latencyMs: 0,
        detail: '当前使用本地图片模式（随文章发布自动打包进站点）；如需传视频请填写 R2 / S3 配置',
      };
    }

    const started = Date.now();
    try {
      const req = await createSignedHeadBucketRequest(cfg);
      const response = await fetchImpl(req.url, {
        method: 'HEAD',
        headers: req.headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      const latencyMs = Date.now() - started;
      if (response.ok) {
        return {
          ok: true,
          mode: 's3',
          latencyMs,
          detail: '对象存储桶连接正常，凭据有效',
        };
      }
      if (response.status === 403) {
        return {
          ok: false,
          mode: 's3',
          latencyMs,
          detail: '鉴权被拒（403）：请检查 Access Key / Secret Key 与存储桶读写权限',
        };
      }
      if (response.status === 404) {
        return {
          ok: false,
          mode: 's3',
          latencyMs,
          detail: '找不到存储桶（404）：请核对 Bucket 名称与 Endpoint 地址',
        };
      }
      return {
        ok: false,
        mode: 's3',
        latencyMs,
        detail: `存储服务返回状态 ${response.status}，请核对 Endpoint 与网络连通性`,
      };
    } catch (error) {
      const latencyMs = Date.now() - started;
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return {
        ok: false,
        mode: 's3',
        latencyMs,
        detail: timedOut
          ? '连接对象存储超时（10s）'
          : `连接失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** 零配置本地图片上传：魔数校验 + 内容寻址落盘 public/uploads/media/<hash>.<ext>。 */
  async uploadLocalImage(bytes: Buffer): Promise<MediaUploadResult> {
    if (!bytes || bytes.length === 0) {
      throw validationError('上传文件不能为空');
    }
    if (bytes.length > MEDIA_MAX_LOCAL_IMAGE_BYTES) {
      throw new ApiError(
        'media-too-large',
        HttpStatus.PAYLOAD_TOO_LARGE,
        `本地图片单张上限 ${Math.round(MEDIA_MAX_LOCAL_IMAGE_BYTES / (1024 * 1024))} MB`,
      );
    }

    const sniffed = sniffMediaMagicBytes(bytes);
    if (!sniffed) {
      throw new ApiError(
        'media-type-unsupported',
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
        '不支持的文件格式或检测到不安全文件头（仅支持 PNG/JPEG/WebP/GIF/AVIF）',
      );
    }
    if (sniffed.kind !== 'image') {
      throw new ApiError(
        'media-video-requires-s3',
        HttpStatus.CONFLICT,
        '视频文件需要配置对象存储（如 Cloudflare R2）后直传，请先在设置页配置媒体存储',
      );
    }

    const repoRoot = this.repoRootResolver();
    if (!repoRoot) {
      throw new ApiError('content-repo-unavailable', HttpStatus.SERVICE_UNAVAILABLE, '内容仓库目录不可用');
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const filename = `${sha256.slice(0, 24)}${sniffed.ext}`;
    const absPath = path.join(repoRoot, 'public/uploads/media', filename);

    try {
      const existing = await fs.stat(absPath);
      if (existing.size !== bytes.length) {
        await atomicWriteFile(absPath, bytes, { mkdir: true });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        await atomicWriteFile(absPath, bytes, { mkdir: true });
      } else {
        throw err;
      }
    }

    return {
      url: `${LOCAL_MEDIA_URL_PREFIX}${filename}`,
      storage: 'local',
      sha256,
      mime: sniffed.mime,
      bytes: bytes.length,
      filename,
    };
  }

  /** 管理端预览读取本地图片（防路径穿越；磁盘不存在时兜底读 Git HEAD 兼容 sparse-checkout）。 */
  async readLocalMedia(filename: string): Promise<{ bytes: Buffer; mime: string; filename: string }> {
    const clean = filename.trim().toLowerCase();
    if (!LOCAL_MEDIA_FILENAME_RE.test(clean)) {
      throw new ApiError('media-not-found', HttpStatus.NOT_FOUND, '媒体文件不存在');
    }
    const repoRoot = this.repoRootResolver();
    if (!repoRoot) {
      throw new ApiError('content-repo-unavailable', HttpStatus.SERVICE_UNAVAILABLE, '内容仓库目录不可用');
    }

    const relPath = `public/uploads/media/${clean}`;
    const absPath = path.join(repoRoot, relPath);
    let bytes: Buffer | null = null;
    try {
      bytes = await fs.readFile(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (!bytes) {
      const blob = await gitTry(repoRoot, ['rev-parse', '--verify', `HEAD:${relPath}`]);
      if (blob) {
        bytes = await gitSpawnBuf(repoRoot, ['cat-file', 'blob', blob]);
      }
    }

    if (!bytes) {
      throw new ApiError('media-not-found', HttpStatus.NOT_FOUND, '媒体文件不存在');
    }
    const sniffed = sniffMediaMagicBytes(bytes);
    if (!sniffed || sniffed.kind !== 'image') {
      throw new ApiError('media-type-unsupported', HttpStatus.UNSUPPORTED_MEDIA_TYPE, '媒体文件头校验未通过');
    }
    return { bytes, mime: sniffed.mime, filename: clean };
  }

  /** 生成对象存储直传预签名 URL（浏览器直传 R2；先做轻量 HEAD 探测，同 SHA-256 已存在时秒传跳过 PUT）。 */
  async presignUpload(
    input: MediaPresignRequest,
    fetchImpl: typeof fetch = fetch,
  ): Promise<MediaPresignResponse> {
    const kind = input.kind;
    if (kind !== 'image' && kind !== 'video' && kind !== 'poster') {
      throw validationError('媒体类型仅支持 image、video 或 poster');
    }
    const sha256 = typeof input.sha256 === 'string' ? input.sha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(sha256)) {
      throw validationError('缺少有效的 SHA-256 校验和');
    }
    const mime = typeof input.mime === 'string' ? input.mime.trim().toLowerCase() : '';
    const ext = kind === 'video' ? VIDEO_MIME_TO_EXT[mime] : IMAGE_MIME_TO_EXT[mime];
    if (!ext) {
      throw validationError(
        kind === 'video'
          ? '视频格式仅支持 MP4、WebM 或 QuickTime (.mov)'
          : '图片格式仅支持 WebP、PNG、JPEG、GIF 或 AVIF',
      );
    }
    const bytes = Number(input.bytes);
    const maxBytes = kind === 'video' ? MEDIA_MAX_REMOTE_VIDEO_BYTES : MEDIA_MAX_REMOTE_IMAGE_BYTES;
    if (!Number.isFinite(bytes) || bytes < 1) {
      throw validationError('文件大小无效');
    }
    if (bytes > maxBytes) {
      throw new ApiError(
        'media-too-large',
        HttpStatus.PAYLOAD_TOO_LARGE,
        `单文件大小超过上限（最大 ${Math.round(maxBytes / (1024 * 1024))} MB）`,
      );
    }

    const cfg = this.storage.read();
    if (!cfg) {
      throw new ApiError(
        'media-storage-unconfigured',
        HttpStatus.CONFLICT,
        '尚未配置对象存储（如 Cloudflare R2），请先前往设置页开启媒体存储',
      );
    }

    const folder = kind === 'video' ? 'videos' : kind === 'poster' ? 'posters' : 'images';
    const key = `media/${folder}/${sha256.slice(0, 24)}${ext}`;

    let alreadyExists = false;
    try {
      const headReq = await createSignedHeadObjectRequest(cfg, key);
      const headRes = await fetchImpl(headReq.url, {
        method: 'HEAD',
        headers: headReq.headers,
        signal: AbortSignal.timeout(DEDUPE_HEAD_TIMEOUT_MS),
      });
      alreadyExists = headRes.ok;
    } catch {
      // fail-open：HEAD 超时或网络抖动时回退正常预签名 PUT，不阻塞上传
      alreadyExists = false;
    }

    const signed = await createPresignedPutUrl({
      endpoint: cfg.endpoint,
      region: cfg.region,
      bucket: cfg.bucket,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      key,
      contentType: mime,
      expiresInSec: PRESIGN_EXPIRES_SEC,
    });

    return {
      uploadUrl: signed.uploadUrl,
      publicUrl: `${cfg.publicBaseUrl}/${key}`,
      key,
      method: 'PUT',
      headers: signed.headers,
      expiresInSec: signed.expiresInSec,
      ...(alreadyExists ? { alreadyExists: true } : {}),
    };
  }
}
