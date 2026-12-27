/**
 * 基于 aws4fetch 的 S3 / R2 SigV4 签名适配器。
 * 兼容 Cloudflare R2、Tencent COS、Aliyun OSS、MinIO 与 AWS S3，用于：
 * 1) 浏览器直传对象存储的短时预签名 PUT URL（仅签 host 与 content-type）；
 * 2) 服务端只读 HEAD Bucket / HEAD Object 与直传 PUT Object 请求签名。
 */
import { AwsClient } from 'aws4fetch';
import { sha256Hex } from '../common/crypto';

export interface S3ConnectionConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface PresignPutInput extends S3ConnectionConfig {
  key: string;
  contentType: string;
  expiresInSec?: number;
  now?: Date;
}

export interface PresignedPutResult {
  uploadUrl: string;
  headers: Record<string, string>;
  expiresInSec: number;
}

export interface SignedHeadRequest {
  url: string;
  headers: Record<string, string>;
}

export interface SignedPutObjectInput {
  key: string;
  body: Buffer | string;
  contentType: string;
  cacheControl?: string;
  now?: Date;
}

export interface SignedPutObjectRequest {
  url: string;
  headers: Record<string, string>;
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function toAmzDatetime(date: Date = new Date()): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function createS3Client(config: S3ConnectionConfig): AwsClient {
  return new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 's3',
    region: config.region || 'auto',
  });
}

function buildS3ObjectUrl(endpoint: string, bucket: string, key = ''): URL {
  const url = new URL(endpoint);
  const basePath = url.pathname.replace(/\/+$/, '');
  const cleanKey = key.replace(/^\/+/, '');
  const segments = [
    ...(basePath ? basePath.split('/').filter(Boolean) : []),
    encodeURIComponent(bucket),
    ...(cleanKey ? cleanKey.split('/').map(encodeURIComponent) : []),
  ];
  url.pathname = `/${segments.join('/')}`;
  url.search = '';
  url.hash = '';
  return url;
}

/** 生成 S3 / R2 兼容的 SigV4 Query 预签名 PUT URL（仅签 host 与 content-type，最小化 CORS 门槛）。 */
export async function createPresignedPutUrl(input: PresignPutInput): Promise<PresignedPutResult> {
  const expiresInSec = Math.min(3600, Math.max(60, Math.round(input.expiresInSec ?? 600)));
  const url = buildS3ObjectUrl(input.endpoint, input.bucket, input.key);
  url.searchParams.set('X-Amz-Expires', String(expiresInSec));

  const signed = await createS3Client(input).sign(url.toString(), {
    method: 'PUT',
    headers: { 'Content-Type': input.contentType },
    aws: {
      signQuery: true,
      allHeaders: true,
      datetime: toAmzDatetime(input.now),
    },
  });

  return {
    uploadUrl: signed.url,
    headers: { 'Content-Type': input.contentType },
    expiresInSec,
  };
}

async function createSignedHeadPathRequest(
  config: S3ConnectionConfig,
  key: string,
  now?: Date,
): Promise<SignedHeadRequest> {
  const url = buildS3ObjectUrl(config.endpoint, config.bucket, key);
  const signed = await createS3Client(config).sign(url.toString(), {
    method: 'HEAD',
    headers: { 'x-amz-content-sha256': EMPTY_SHA256 },
    aws: { datetime: toAmzDatetime(now) },
  });

  return {
    url: signed.url,
    headers: {
      'x-amz-date': signed.headers.get('x-amz-date')!,
      'x-amz-content-sha256': signed.headers.get('x-amz-content-sha256')!,
      Authorization: signed.headers.get('authorization')!,
    },
  };
}

/** 生成只读 HEAD Bucket 签名请求，用于服务端连通性与凭据验证（不写入对象）。 */
export function createSignedHeadBucketRequest(
  config: S3ConnectionConfig,
  now?: Date,
): Promise<SignedHeadRequest> {
  return createSignedHeadPathRequest(config, '', now);
}

/** 生成只读 HEAD Object 签名请求，用于内容寻址秒传去重（对象已存在时免重传）。 */
export function createSignedHeadObjectRequest(
  config: S3ConnectionConfig,
  key: string,
  now?: Date,
): Promise<SignedHeadRequest> {
  return createSignedHeadPathRequest(config, key, now);
}

/** 生成服务端直传 PUT Object 的 SigV4 签名请求（用于向 R2 推送公开内容实时快照 JSON）。 */
export async function createSignedPutObjectRequest(
  config: S3ConnectionConfig,
  input: SignedPutObjectInput,
): Promise<SignedPutObjectRequest> {
  const url = buildS3ObjectUrl(config.endpoint, config.bucket, input.key);
  const payloadHash = sha256Hex(typeof input.body === 'string' ? Buffer.from(input.body, 'utf8') : input.body);

  const signed = await createS3Client(config).sign(url.toString(), {
    method: 'PUT',
    headers: {
      'Content-Type': input.contentType,
      ...(input.cacheControl ? { 'Cache-Control': input.cacheControl } : {}),
      'x-amz-content-sha256': payloadHash,
    },
    aws: {
      allHeaders: true,
      datetime: toAmzDatetime(input.now),
    },
  });

  return {
    url: signed.url,
    headers: {
      'Content-Type': input.contentType,
      ...(input.cacheControl ? { 'Cache-Control': input.cacheControl } : {}),
      'x-amz-date': signed.headers.get('x-amz-date')!,
      'x-amz-content-sha256': signed.headers.get('x-amz-content-sha256')!,
      Authorization: signed.headers.get('authorization')!,
    },
  };
}
