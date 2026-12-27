import { resolvePublicSiteUrl } from '@walker/shared/i18n';
import { verifyPublicSnapshot } from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import type { VerifiedPublicSnapshot } from './fs-public-snapshot.repository';

export const NO_CACHE_HEADERS = {
  'cache-control': 'no-cache, no-store, must-revalidate',
  pragma: 'no-cache',
} as const;

export function cacheBustUrl(url: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}_t=${Date.now()}`;
}

/**
 * 统一从线上公开站点拉取并校验 `public-manifest.json`：
 * 强制禁用缓存、限制超时，并通过 `verifyPublicSnapshot` 核验逐条与整包摘要。
 */
export async function fetchVerifiedPublicManifest(options?: {
  siteBase?: string;
  timeoutMs?: number;
}): Promise<VerifiedPublicSnapshot> {
  const base = resolvePublicSiteUrl(options?.siteBase || process.env.PUBLIC_SITE_URL);
  const res = await fetch(cacheBustUrl(`${base}/public-manifest.json`), {
    headers: {
      accept: 'application/json',
      ...NO_CACHE_HEADERS,
    },
    signal: AbortSignal.timeout(options?.timeoutMs ?? 10_000),
  });
  if (!res.ok) {
    throw new Error(`manifest-http-${res.status}`);
  }
  const raw = (await res.json()) as unknown;
  if (!verifyPublicSnapshot(raw, sha256Hex)) {
    throw new Error('manifest-hash-invalid');
  }
  return raw as VerifiedPublicSnapshot;
}
