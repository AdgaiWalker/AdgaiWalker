/**
 * 对象存储配置持久化：`<AdgaiWalker DSH_HOME>/media-storage.json`（0600，不进 Git）。
 *
 * 未配置时默认回退本地图片模式（public/uploads/media）；
 * 若未写文件但设置了 `WALKER_MEDIA_S3_*` 环境变量，也支持以环境变量只读回退。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  MEDIA_MAX_LOCAL_IMAGE_BYTES,
  MEDIA_MAX_REMOTE_VIDEO_BYTES,
  type MediaStorageConfigView,
} from '@walker/shared/media';
import { atomicWriteFileSync } from '../common/fs-atomic';
import { resolveModelHomeDir } from '../runtime/dsh-home-paths';

export interface StoredMediaStorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  publicBaseUrl: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function readEnvFallback(env: NodeJS.ProcessEnv = process.env): StoredMediaStorageConfig | null {
  const endpoint = env.WALKER_MEDIA_S3_ENDPOINT?.trim().replace(/\/+$/, '') ?? '';
  const bucket = env.WALKER_MEDIA_S3_BUCKET?.trim() ?? '';
  const publicBaseUrl = env.WALKER_MEDIA_S3_PUBLIC_URL?.trim().replace(/\/+$/, '') ?? '';
  const accessKeyId = env.WALKER_MEDIA_S3_ACCESS_KEY_ID?.trim() ?? '';
  const secretAccessKey = env.WALKER_MEDIA_S3_SECRET_ACCESS_KEY?.trim() ?? '';
  const region = env.WALKER_MEDIA_S3_REGION?.trim() || 'auto';
  if (!endpoint || !bucket || !publicBaseUrl || !accessKeyId || !secretAccessKey) {
    return null;
  }
  return { endpoint, region, bucket, publicBaseUrl, accessKeyId, secretAccessKey };
}

function isValidStored(value: unknown): value is StoredMediaStorageConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.endpoint === 'string' &&
    typeof r.region === 'string' &&
    typeof r.bucket === 'string' &&
    typeof r.publicBaseUrl === 'string' &&
    typeof r.accessKeyId === 'string' &&
    typeof r.secretAccessKey === 'string' &&
    r.endpoint.length > 0 &&
    r.bucket.length > 0 &&
    r.publicBaseUrl.length > 0 &&
    r.accessKeyId.length > 0 &&
    r.secretAccessKey.length > 0
  );
}

@Injectable()
export class FsMediaStorageConfig {
  private readonly root: string;

  constructor(homeDir: string = resolveModelHomeDir()) {
    this.root = homeDir;
  }

  location(): string {
    return path.join(this.root, 'media-storage.json');
  }

  read(): StoredMediaStorageConfig | null {
    const file = this.location();
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
        return isValidStored(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return readEnvFallback();
  }

  write(config: StoredMediaStorageConfig): void {
    atomicWriteFileSync(
      this.location(),
      `${JSON.stringify(config, null, 2)}\n`,
      { mode: 0o600, mkdir: true },
    );
  }

  clear(): boolean {
    const file = this.location();
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file, { force: true });
    return true;
  }

  toView(): MediaStorageConfigView {
    const cfg = this.read();
    return {
      mode: cfg ? 's3' : 'local',
      endpoint: cfg?.endpoint ?? '',
      region: cfg?.region ?? 'auto',
      bucket: cfg?.bucket ?? '',
      publicBaseUrl: cfg?.publicBaseUrl ?? '',
      accessKeyId: cfg?.accessKeyId ?? '',
      hasSecretAccessKey: Boolean(cfg?.secretAccessKey),
      configLocation: this.location(),
      localImageMaxBytes: MEDIA_MAX_LOCAL_IMAGE_BYTES,
      remoteVideoMaxBytes: MEDIA_MAX_REMOTE_VIDEO_BYTES,
    };
  }
}
