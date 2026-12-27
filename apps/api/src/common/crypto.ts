import { createHash } from 'node:crypto';

/** 全 API 统一内容与契约 SHA-256 十六进制摘要函数（UTF-8 / Buffer） */
export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
