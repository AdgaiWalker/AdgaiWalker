import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http-error';

export interface VerifiedCuspnowUser {
  sub: string;
  handle: string;
  trustLevel: number;
  actorType: 'human' | 'bot';
  botId?: string;
}

interface Ed25519Jwk {
  kty: string;
  crv: string;
  kid: string;
  x: string;
}

const JWKS_CACHE_TTL_MS = 15 * 60_000;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 15_000;

function base64UrlToBuffer(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export interface CuspnowVerifierOptions {
  issuer?: string | null;
  clientId?: string | null;
  clubOrigin?: string | null;
  fetchImpl?: typeof fetch;
}

/**
 * Pure in-memory Ed25519 JWKS verifier for CuspNow ID (id.cuspnow.com).
 * Zero SQLite migrations, zero new tables, safe when CUSPNOW_ISSUER is unset.
 */
@Injectable()
export class CuspnowJwtVerifier {
  private readonly configuredIssuer: string | null;
  private readonly configuredClientId: string;
  private readonly configuredClubOrigin: string | null;
  private readonly fetchFn: typeof fetch;
  private cachedKeys: Ed25519Jwk[] = [];
  private cachedAt = 0;
  private lastForceRefreshAt = 0;

  constructor(options?: CuspnowVerifierOptions) {
    const rawIssuer = options?.issuer !== undefined ? options.issuer : process.env.CUSPNOW_ISSUER;
    const trimmedIssuer = rawIssuer?.trim().replace(/\/+$/, '') ?? '';
    this.configuredIssuer = trimmedIssuer || null;
    this.configuredClientId =
      (options?.clientId !== undefined ? options.clientId : process.env.CUSPNOW_CLIENT_ID)?.trim() ||
      'iwalk-web';
    const rawClub =
      options?.clubOrigin !== undefined ? options.clubOrigin : process.env.GOODLOOP_CLUB_ORIGIN;
    const trimmedClub = rawClub?.trim().replace(/\/+$/, '') ?? '';
    this.configuredClubOrigin = trimmedClub || null;
    this.fetchFn = options?.fetchImpl ?? fetch;
  }

  isEnabled(): boolean {
    return this.configuredIssuer !== null;
  }

  issuer(): string | null {
    return this.configuredIssuer;
  }

  clientId(): string | null {
    return this.configuredIssuer ? this.configuredClientId : null;
  }

  clubOrigin(): string | null {
    return this.configuredClubOrigin;
  }

  async verifyAuthorizationHeader(
    authHeader: string | undefined,
    botApprovalHeader?: string,
  ): Promise<VerifiedCuspnowUser | null> {
    if (!authHeader || !this.configuredIssuer) return null;
    const match = authHeader.trim().match(/^Bearer\s+(\S+)$/i);
    if (!match?.[1]) return null;

    const payload = await this.verifyEd25519Jwt(match[1], this.configuredClientId);
    const sub = typeof payload.sub === 'string' ? payload.sub : '';
    const handle = typeof payload.handle === 'string' ? payload.handle : sub;
    if (!sub) {
      throw new ApiError('invalid-auth-token', 401, '未然账号访问令牌缺少用户标识');
    }

    const actorType = payload.actor_type === 'bot' ? 'bot' : 'human';
    const botId = typeof payload.bot_id === 'string' ? payload.bot_id : undefined;

    if (actorType === 'bot') {
      if (!botApprovalHeader || !botId) {
        throw new ApiError('bot-approval-required', 403, 'Bot 子账号调用站内 AI 问答需先获得主账号审批票据');
      }
      const approval = await this.verifyEd25519Jwt(
        botApprovalHeader.trim(),
        this.configuredClientId,
        'bot-approval+jwt',
      );
      if (
        approval.risk_category !== 'paid_spend' ||
        approval.bot_id !== botId ||
        approval.owner_sub !== sub
      ) {
        throw new ApiError('bot-approval-required', 403, 'Bot 审批票据无效或与当前调用不匹配');
      }
    }

    return {
      sub,
      handle,
      trustLevel: typeof payload.trust_level === 'number' ? payload.trust_level : 0,
      actorType,
      ...(botId ? { botId } : {}),
    };
  }

  private async fetchJwks(force: boolean): Promise<Ed25519Jwk[]> {
    const now = Date.now();
    if (!force && this.cachedKeys.length > 0 && now - this.cachedAt < JWKS_CACHE_TTL_MS) {
      return this.cachedKeys;
    }
    if (force && now - this.lastForceRefreshAt < UNKNOWN_KID_REFRESH_COOLDOWN_MS) {
      return this.cachedKeys;
    }
    if (force) this.lastForceRefreshAt = now;

    const res = await this.fetchFn(`${this.configuredIssuer}/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new ApiError('jwks-unavailable', 502, '暂时无法校验未然账号签名公钥');
    }
    const data = (await res.json()) as { keys?: Ed25519Jwk[] };
    this.cachedKeys = Array.isArray(data.keys)
      ? data.keys.filter((k) => k.kty === 'OKP' && k.crv === 'Ed25519' && typeof k.kid === 'string' && typeof k.x === 'string')
      : [];
    this.cachedAt = now;
    return this.cachedKeys;
  }

  private async verifyEd25519Jwt(
    token: string,
    expectedAud: string,
    expectedTyp?: string,
  ): Promise<Record<string, unknown>> {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new ApiError('invalid-auth-token', 401, '未然账号令牌格式错误');
    }
    const [rawHeader, rawPayload, rawSig] = parts as [string, string, string];
    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(base64UrlToBuffer(rawHeader).toString('utf8')) as Record<string, unknown>;
      payload = JSON.parse(base64UrlToBuffer(rawPayload).toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new ApiError('invalid-auth-token', 401, '未然账号令牌解码失败');
    }

    if (header.alg !== 'EdDSA' || typeof header.kid !== 'string') {
      throw new ApiError('invalid-auth-token', 401, '不支持的令牌签名算法');
    }
    if (expectedTyp && header.typ !== expectedTyp) {
      throw new ApiError('invalid-auth-token', 403, '审批票据类型不匹配');
    }

    let keys = await this.fetchJwks(false);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await this.fetchJwks(true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) {
      throw new ApiError('invalid-auth-token', 401, '未找到对应的令牌验签公钥');
    }

    const publicKey = crypto.createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x },
      format: 'jwk',
    });
    const valid = crypto.verify(
      null,
      Buffer.from(`${rawHeader}.${rawPayload}`, 'utf8'),
      publicKey,
      base64UrlToBuffer(rawSig),
    );
    if (!valid) {
      throw new ApiError('invalid-auth-token', 401, '未然账号令牌签名校验失败');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.iss !== this.configuredIssuer) {
      throw new ApiError('invalid-auth-token', 401, '令牌签发方不匹配');
    }
    if (payload.aud !== expectedAud) {
      throw new ApiError('invalid-auth-token', 401, '令牌目标受众不匹配');
    }
    if (typeof payload.exp !== 'number' || payload.exp + 30 <= nowSec) {
      throw new ApiError('auth-token-expired', 401, '登录令牌已过期，请重新登录未然账号');
    }
    if (typeof payload.nbf === 'number' && payload.nbf - 30 > nowSec) {
      throw new ApiError('invalid-auth-token', 401, '令牌尚未生效');
    }
    return payload;
  }
}
