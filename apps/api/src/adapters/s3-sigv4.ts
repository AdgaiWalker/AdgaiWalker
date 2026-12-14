/**
 * 零依赖 AWS Signature Version 4 签名器（纯 node:crypto）。
 * 兼容 Cloudflare R2、Tencent COS、Aliyun OSS、MinIO 与 AWS S3，
 * 用于：
 * 1) 浏览器直传对象存储的短时预签名 PUT URL（避免大视频经过低带宽 API 服务器）；
 * 2) 服务端只读 HEAD Bucket 连通性与凭据校验。
 */
import { createHash, createHmac } from 'node:crypto';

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

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmacBuf(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function hmacHex(key: Buffer, data: string): string {
  return createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

export function encodeRfc3986(input: string): string {
  return encodeURIComponent(input).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveSigningKey(secretAccessKey: string, dateStamp: string, region: string): Buffer {
  const kDate = hmacBuf(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacBuf(kDate, region);
  const kService = hmacBuf(kRegion, 's3');
  return hmacBuf(kService, 'aws4_request');
}

function buildCanonicalPath(endpointUrl: URL, bucket: string, key: string): string {
  const basePath = endpointUrl.pathname.replace(/\/+$/, '');
  const cleanKey = key.replace(/^\/+/, '');
  const segments = [
    ...(basePath ? basePath.split('/').filter(Boolean).map(encodeRfc3986) : []),
    encodeRfc3986(bucket),
    ...(cleanKey ? cleanKey.split('/').map(encodeRfc3986) : []),
  ];
  return `/${segments.join('/')}`;
}

/** 生成 S3 / R2 兼容的 SigV4 Query 预签名 PUT URL（仅签 host 与 content-type，最小化 CORS 门槛）。 */
export function createPresignedPutUrl(input: PresignPutInput): PresignedPutResult {
  const endpointUrl = new URL(input.endpoint);
  const expiresInSec = Math.min(3600, Math.max(60, Math.round(input.expiresInSec ?? 600)));
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const region = input.region || 'auto';
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const canonicalUri = buildCanonicalPath(endpointUrl, input.bucket, input.key);
  const signedHeaders = 'content-type;host';
  const host = endpointUrl.host;

  const queryPairs: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${input.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresInSec)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];
  const canonicalQuery = queryPairs
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .sort()
    .join('&');

  const canonicalHeaders = `content-type:${input.contentType}\nhost:${host}\n`;
  const canonicalRequest = [
    'PUT',
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(input.secretAccessKey, dateStamp, region);
  const signature = hmacHex(signingKey, stringToSign);
  const uploadUrl = `${endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;

  return {
    uploadUrl,
    headers: { 'Content-Type': input.contentType },
    expiresInSec,
  };
}

function createSignedHeadPathRequest(
  config: S3ConnectionConfig,
  key: string,
  now: Date = new Date(),
): SignedHeadRequest {
  const endpointUrl = new URL(config.endpoint);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const region = config.region || 'auto';
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const canonicalUri = buildCanonicalPath(endpointUrl, config.bucket, key);
  const host = endpointUrl.host;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalHeaders = [
    `host:${host}`,
    `x-amz-content-sha256:${EMPTY_SHA256}`,
    `x-amz-date:${amzDate}`,
    '',
  ].join('\n');

  const canonicalRequest = [
    'HEAD',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    EMPTY_SHA256,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(config.secretAccessKey, dateStamp, region);
  const signature = hmacHex(signingKey, stringToSign);

  return {
    url: `${endpointUrl.origin}${canonicalUri}`,
    headers: {
      'x-amz-date': amzDate,
      'x-amz-content-sha256': EMPTY_SHA256,
      Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

/** 生成只读 HEAD Bucket 签名请求，用于服务端连通性与凭据验证（不写入对象）。 */
export function createSignedHeadBucketRequest(
  config: S3ConnectionConfig,
  now: Date = new Date(),
): SignedHeadRequest {
  return createSignedHeadPathRequest(config, '', now);
}

/** 生成只读 HEAD Object 签名请求，用于内容寻址秒传去重（对象已存在时免重传）。 */
export function createSignedHeadObjectRequest(
  config: S3ConnectionConfig,
  key: string,
  now: Date = new Date(),
): SignedHeadRequest {
  return createSignedHeadPathRequest(config, key, now);
}

/** 生成服务端直传 PUT Object 的 SigV4 签名请求（用于向 R2 推送公开内容实时快照 JSON）。 */
export function createSignedPutObjectRequest(
  config: S3ConnectionConfig,
  input: SignedPutObjectInput,
): SignedPutObjectRequest {
  const endpointUrl = new URL(config.endpoint);
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const region = config.region || 'auto';
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const canonicalUri = buildCanonicalPath(endpointUrl, config.bucket, input.key);
  const host = endpointUrl.host;
  const payloadHash = sha256Hex(typeof input.body === 'string' ? Buffer.from(input.body, 'utf8') : input.body);

  const headerPairs: Array<[string, string]> = [];
  if (input.cacheControl) headerPairs.push(['cache-control', input.cacheControl]);
  headerPairs.push(
    ['content-type', input.contentType],
    ['host', host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  );
  headerPairs.sort(([a], [b]) => a.localeCompare(b));

  const signedHeaders = headerPairs.map(([k]) => k).join(';');
  const canonicalHeaders = `${headerPairs.map(([k, v]) => `${k}:${v}`).join('\n')}\n`;
  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(config.secretAccessKey, dateStamp, region);
  const signature = hmacHex(signingKey, stringToSign);

  return {
    url: `${endpointUrl.origin}${canonicalUri}`,
    headers: {
      'Content-Type': input.contentType,
      ...(input.cacheControl ? { 'Cache-Control': input.cacheControl } : {}),
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}
