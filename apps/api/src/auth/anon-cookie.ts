import { randomBytes } from 'node:crypto';
import type { Response } from 'express';
import { sha256Hex } from '../common/crypto';

const COOKIE_NAME = 'walker-anon';
const MAX_AGE_SEC = 2_592_000; // 30 天
const COOKIE_RE = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`);
/** cookie 值：32 字节随机 hex。bearer token 形态，伪造值不会命中任何已登记的服务端 hash。 */
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

/**
 * HTTP 层：解析或签发游客匿名 cookie（HttpOnly + SameSite=Lax + Secure）。
 * cookie 是 bearer token；服务端只存它的 sha256（见 hashAnonId），
 * 任意注入的 ID 不会命中他人记录——fail-closed 视为新访客。
 * 不含业务规则（配额在 PrismaGuestQuotaAdapter）。
 */
export function resolveOrSetAnonId(
  cookieHeader: string | undefined,
  res: Response,
): string {
  const match = cookieHeader?.match(COOKIE_RE);
  if (match?.[1]) {
    let value: string | null = null;
    try {
      value = decodeURIComponent(match[1]);
    } catch {
      value = null;
    }
    if (value && TOKEN_PATTERN.test(value)) return value;
    // 形状不符或格式损坏的值一律重签，不沿用注入值也不抛 500
  }
  const id = randomBytes(32).toString('hex');
  const secure = process.env.WALKER_ANON_COOKIE_SECURE === '0' ? '' : '; Secure';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${id}; Path=/; Max-Age=${MAX_AGE_SEC}; SameSite=Lax; HttpOnly${secure}`,
  );
  return id;
}

/** 匿名身份的服务端存储形态：sha256。明文 token 只在 HTTP 层存在，不落库。 */
export function hashAnonId(anonId: string): string {
  return sha256Hex(anonId);
}

function readSingleHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const raw = headers[name];
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export function extractClientIpKey(req: {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}): string {
  // 优先信任反代网关注入的真实对端 IP，防止客户端伪造 X-Forwarded-For 首位绕过限流。
  const caddyRemote = readSingleHeader(req.headers, 'x-caddy-remote-ip');
  if (caddyRemote) return caddyRemote;
  const realIp = readSingleHeader(req.headers, 'x-real-ip');
  if (realIp) return realIp;
  const forwarded = req.headers['x-forwarded-for'];
  const rawList = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
  if (rawList) {
    const parts = rawList.split(',').map((item) => item.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1]!;
  }
  return req.socket?.remoteAddress || 'unknown';
}
