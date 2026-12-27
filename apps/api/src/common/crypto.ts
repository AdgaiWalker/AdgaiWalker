import { createHash, randomBytes } from 'node:crypto';

/** 全 API 统一内容与契约 SHA-256 十六进制摘要函数（UTF-8 / Buffer） */
export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** ULID 风格时间有序 ID（无外部依赖） */
export function newId(): string {
  const t = Date.now().toString(36);
  const r = randomBytes(10).toString('hex');
  return `${t}${r}`;
}
