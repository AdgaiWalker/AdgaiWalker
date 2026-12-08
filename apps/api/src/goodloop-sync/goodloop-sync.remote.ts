/**
 * Goodloop（goodloop.si）上线核对适配层：
 * 推送到 deepseek-bot-guide 后，按 iwalk 相同退避节奏核对 https://goodloop.si/start/<doc>
 * 是否已出现新内容（或已下线）；支持配置核对 URL 与测试注入假实现。
 */
import { cacheBustUrl, NO_CACHE_HEADERS } from '../adapters/live-public-manifest';

export interface GoodloopLiveVerifyInput {
  url: string;
  mode: 'present' | 'absent';
  expectedTitle?: string | null;
  expectedSnippet?: string | null;
  timeoutMs?: number;
}

export interface GoodloopLiveVerifyResult {
  ok: boolean;
  statusCode?: number;
  reason?: string;
}

export interface GoodloopLiveVerifierPort {
  verifyLivePage(input: GoodloopLiveVerifyInput): Promise<GoodloopLiveVerifyResult>;
}

function decodeBasicHtmlEntities(html: string): string {
  return html
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ');
}

export class HttpGoodloopLiveVerifier implements GoodloopLiveVerifierPort {
  async verifyLivePage(input: GoodloopLiveVerifyInput): Promise<GoodloopLiveVerifyResult> {
    const timeoutMs = Math.max(500, input.timeoutMs ?? 10_000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      const response = await fetch(cacheBustUrl(input.url), {
        signal: controller.signal,
        headers: {
          accept: 'text/html, application/xhtml+xml',
          ...NO_CACHE_HEADERS,
        },
      });

      if (input.mode === 'absent') {
        if (response.status === 404 || response.status === 410) {
          return { ok: true, statusCode: response.status };
        }
        return {
          ok: false,
          statusCode: response.status,
          reason: `expected-absent-but-http-${response.status}`,
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          statusCode: response.status,
          reason: `goodloop-http-${response.status}`,
        };
      }

      const rawHtml = await response.text();
      const decoded = decodeBasicHtmlEntities(rawHtml);

      if (input.expectedTitle && !decoded.includes(input.expectedTitle)) {
        return {
          ok: false,
          statusCode: response.status,
          reason: 'goodloop-title-not-live-yet',
        };
      }

      if (input.expectedSnippet && !decoded.includes(input.expectedSnippet)) {
        return {
          ok: false,
          statusCode: response.status,
          reason: 'goodloop-content-not-live-yet',
        };
      }

      return { ok: true, statusCode: response.status };
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError';
      return {
        ok: false,
        reason: isAbort
          ? 'goodloop-verify-timeout'
          : error instanceof Error
            ? error.message
            : 'goodloop-verify-failed',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
