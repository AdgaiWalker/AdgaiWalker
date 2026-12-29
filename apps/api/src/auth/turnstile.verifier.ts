/**
 * Cloudflare Turnstile 服务端 Siteverify 校验器（按 turnstile-spin 规范实现）。
 * - 未配置 TURNSTILE_SECRET 时跳过校验（siteKey() 亦返回 null，前后端严格同步）。
 * - 配置后 fail-closed：校验 token 长度、success === true、action 精确匹配与 hostname 白名单。
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiError } from '../common/http-error';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const SITEVERIFY_TIMEOUT_MS = 10_000;
const MAX_TOKEN_LEN = 2048;

type SiteverifyResponse = {
  success?: boolean;
  action?: string;
  hostname?: string;
  'error-codes'?: string[];
};

export interface TurnstileVerifyInput {
  token: unknown;
  clientIp: string;
  expectedAction?: string;
}

@Injectable()
export class TurnstileVerifier {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  isEnabled(): boolean {
    return Boolean(process.env.TURNSTILE_SECRET?.trim());
  }

  siteKey(): string | null {
    if (!this.isEnabled()) return null;
    return process.env.TURNSTILE_SITE_KEY?.trim() || null;
  }

  private expectedHostnames(): Set<string> {
    return new Set(
      (process.env.TURNSTILE_HOSTNAMES ?? '')
        .split(',')
        .map((hostname) => hostname.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  private reject(reason: string, extra: Record<string, unknown> = {}): never {
    // eslint-disable-next-line no-console
    console.warn(JSON.stringify({ level: 'warn', msg: 'turnstile_rejected', reason, ...extra }));
    throw new ApiError('turnstile-failed', HttpStatus.FORBIDDEN, '人机验证未通过，请刷新页面后重试');
  }

  async verify(input: TurnstileVerifyInput): Promise<{ ok: true; skipped?: boolean }> {
    const secret = process.env.TURNSTILE_SECRET?.trim();
    if (!secret) return { ok: true, skipped: true };

    const expectedAction = input.expectedAction ?? 'intake';
    const hostnames = this.expectedHostnames();
    const token = typeof input.token === 'string' ? input.token.trim() : '';

    if (token.length === 0 || token.length > MAX_TOKEN_LEN) {
      this.reject('missing-or-invalid-token', { tokenPresent: token.length > 0 });
    }
    if (hostnames.size === 0) {
      this.reject('missing-expected-hostnames');
    }

    let result: SiteverifyResponse;
    try {
      const response = await this.fetchImpl(SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
        body: new URLSearchParams({
          secret,
          response: token,
          remoteip: input.clientIp,
        }),
      });
      if (!response.ok) this.reject('siteverify-http-error', { status: response.status });
      result = (await response.json()) as SiteverifyResponse;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.reject('siteverify-network-error');
    }

    const hostname = typeof result.hostname === 'string' ? result.hostname.trim().toLowerCase() : '';
    if (
      result.success !== true ||
      result.action !== expectedAction ||
      !hostnames.has(hostname)
    ) {
      this.reject('siteverify-mismatch', {
        success: Boolean(result.success),
        codes: result['error-codes'] ?? [],
        hostname,
        action: result.action ?? null,
      });
    }

    return { ok: true };
  }
}
