/**
 * Stream–River 读者侧轻感知：
 * 从大河（goodloop.si）的 /.well-known/river.json 静默读取汇流清单，
 * 命中当前文章 slug 时在文末呈现一条安静的“已汇入 Goodloop”外链；
 * 网络不可达、CORS 异常或格式不符时彻底静默降级，绝不阻塞阅读。
 */
import { useEffect, useState } from 'react';
import {
  findRiverConfluenceForStreamSlug,
  GOODLOOP_RIVER_ORIGIN,
  isValidRiverManifest,
  IWALK_STREAM_ID,
  resolveLocalizedConfluence,
  RIVER_MANIFEST_WELL_KNOWN_PATH,
  type RiverConfluence,
  type RiverManifest,
} from '@walker/shared/goodloop';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_RIVER_MANIFEST_URL = `${GOODLOOP_RIVER_ORIGIN}${RIVER_MANIFEST_WELL_KNOWN_PATH}`;

let cachedManifest: RiverManifest | null | undefined;
let inflight: Promise<RiverManifest | null> | null = null;

function resolveRiverManifestUrl(): string {
  const override = (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_RIVER_MANIFEST_URL?.trim();
  return override || DEFAULT_RIVER_MANIFEST_URL;
}

function isTestRuntime(): boolean {
  return (import.meta as { env?: Record<string, string | undefined> }).env?.MODE === 'test';
}

export function resetRiverConfluenceCacheForTest(): void {
  cachedManifest = undefined;
  inflight = null;
}

export async function loadRiverManifest(customFetch?: FetchLike): Promise<RiverManifest | null> {
  if (cachedManifest !== undefined) return cachedManifest;
  if (inflight) return inflight;

  const fetcher: FetchLike | undefined =
    customFetch ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  if (!fetcher) {
    cachedManifest = null;
    return null;
  }

  inflight = (async () => {
    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(4500)
          : undefined;
      const res = await fetcher(resolveRiverManifestUrl(), {
        headers: { Accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) return null;
      const parsed: unknown = await res.json();
      return isValidRiverManifest(parsed) ? parsed : null;
    } catch {
      return null;
    }
  })().then((result) => {
    cachedManifest = result;
    inflight = null;
    return result;
  });

  return inflight;
}

export function useRiverConfluence(
  slug: string,
  locale?: string,
): (RiverConfluence & { localizedUrl: string; localizedGroupPath: string[] }) | null {
  const [manifest, setManifest] = useState<RiverManifest | null>(() => cachedManifest ?? null);

  useEffect(() => {
    if (isTestRuntime() || cachedManifest !== undefined) return;
    let active = true;
    void loadRiverManifest().then((loaded) => {
      if (active && loaded) setManifest(loaded);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!manifest) return null;
  const hit = findRiverConfluenceForStreamSlug(manifest, IWALK_STREAM_ID, slug);
  if (!hit) return null;
  const localized = locale
    ? resolveLocalizedConfluence(manifest, hit, locale)
    : { url: hit.url, groupPath: hit.groupPath };
  return {
    ...hit,
    localizedUrl: localized.url,
    localizedGroupPath: localized.groupPath,
  };
}
