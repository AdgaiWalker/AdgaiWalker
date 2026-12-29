/**
 * R2 实时公开内容热同步器（浏览器端）：
 * 1) 稳态仅拉取 ~280 字节 live/meta.json（比全量索引小 ~127 倍），时钟无关的 Git 祖先链判定；
 * 2) 仅当远端确实更新时，1 次并行 RTT 同时拉取有变化的索引/正文/译文并原子替换；
 * 3) 离线或 R2 不可用时静默回退静态内容，零打断。
 */
import { useEffect, useSyncExternalStore } from 'react';
import {
  isLiveRevisionNewer,
  isValidLiveContentBodiesPayload,
  isValidLiveContentIndexPayload,
  isValidLiveContentMetaPayload,
  isValidLiveTranslationsPayload,
  LIVE_CONTENT_KEYS,
  LIVE_CONTENT_ORIGIN,
  type LiveContentIndexPayload,
} from '@walker/shared/content';
import { SECONDARY_LOCALES, type SecondaryLocale } from '@walker/shared/i18n';
import { applyLiveContentIndex, type ContentItem } from '../content';
import buildMeta from '../generated/build-meta.json';
import { applyLiveTranslations, hasLoadedTranslations } from '../i18n/translations';

const SYNC_TIMEOUT_MS = 3_500;
const VISIBILITY_RECHECK_COOLDOWN_MS = 4_000;

export interface LiveRevisionState {
  revision: string | null;
  commitAt: string | null;
  generatedAt: string | null;
  recentCommits?: readonly string[] | null;
  bodiesHash?: string | null;
  translationsHashes?: Partial<Record<SecondaryLocale, string>>;
}

const rawMeta = buildMeta as {
  gitCommit?: string | null;
  commitAt?: string | null;
  generatedAt?: string | null;
  recentCommits?: string[];
};

const staticBuildState: LiveRevisionState = {
  revision: typeof rawMeta?.gitCommit === 'string' ? rawMeta.gitCommit : null,
  commitAt: typeof rawMeta?.commitAt === 'string' ? rawMeta.commitAt : null,
  generatedAt: typeof rawMeta?.generatedAt === 'string' ? rawMeta.generatedAt : null,
  recentCommits: Array.isArray(rawMeta?.recentCommits) ? rawMeta.recentCommits : [],
};

let appliedState: LiveRevisionState = { ...staticBuildState };
let liveOverridden = false;
let pending = false;
let lastCheckedAt = 0;
let inflight: Promise<boolean> | null = null;
const pendingListeners = new Set<() => void>();

export function isLiveContentOverridden(): boolean {
  return liveOverridden;
}

export function setLiveContentOverriddenForTest(next: boolean): void {
  liveOverridden = next;
}

function setPending(next: boolean): void {
  if (pending === next) return;
  pending = next;
  for (const listener of pendingListeners) listener();
}

export function subscribeLiveSyncPending(listener: () => void): () => void {
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
  };
}

export function getLiveSyncPending(): boolean {
  return pending;
}

export function useLiveSyncPending(): boolean {
  return useSyncExternalStore(subscribeLiveSyncPending, getLiveSyncPending, getLiveSyncPending);
}

function resolveLiveOrigin(): string {
  const configured = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_LIVE_CONTENT_ORIGIN;
  return (configured?.trim() || LIVE_CONTENT_ORIGIN).replace(/\/+$/, '');
}

async function fetchJsonWithTimeout(url: string, timeoutMs = SYNC_TIMEOUT_MS): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function resetLiveContentSyncStateForTest(overrideBuild?: LiveRevisionState): void {
  appliedState = overrideBuild ? { ...overrideBuild } : { ...staticBuildState };
  liveOverridden = false;
  lastCheckedAt = 0;
  inflight = null;
  setPending(false);
}

function getActiveSecondaryLocales(): SecondaryLocale[] {
  return SECONDARY_LOCALES.filter(
    (loc) =>
      hasLoadedTranslations(loc) ||
      (typeof window !== 'undefined' && window.location.pathname.startsWith(`/${loc}`)),
  );
}

export function syncLiveContent(options?: { origin?: string; force?: boolean }): Promise<boolean> {
  if (inflight) return inflight;
  const now = Date.now();
  if (!options?.force && lastCheckedAt > 0 && now - lastCheckedAt < VISIBILITY_RECHECK_COOLDOWN_MS) {
    return Promise.resolve(false);
  }
  const origin = (options?.origin || resolveLiveOrigin()).replace(/\/+$/, '');
  lastCheckedAt = now;
  setPending(true);

  const run = (async (): Promise<boolean> => {
    try {
      // 1. 优先拉取 ~280 字节原子指针 live/meta.json；旧桶尚未生成 meta 时回退拉取 content-index.json
      const rawPointer = await fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.meta}`);
      let meta = isValidLiveContentMetaPayload(rawPointer) ? rawPointer : null;
      let preloadedIndex: LiveContentIndexPayload | null = null;

      if (!meta) {
        const rawFallback = await fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.index}`);
        if (!isValidLiveContentIndexPayload(rawFallback)) return false;
        if (!isLiveRevisionNewer(rawFallback, appliedState)) return false;
        preloadedIndex = rawFallback;
      } else if (!isLiveRevisionNewer(meta, appliedState)) {
        return false;
      }

      const targetRev = meta ? meta.revision : preloadedIndex!.revision;
      const revQuery = `?rev=${encodeURIComponent(targetRev)}`;
      const needBodies = !meta || !appliedState.bodiesHash || meta.bodiesHash !== appliedState.bodiesHash;
      const activeLocales = getActiveSecondaryLocales().filter(
        (loc) =>
          !meta ||
          !appliedState.translationsHashes?.[loc] ||
          meta.translationsHashes[loc] !== appliedState.translationsHashes[loc],
      );

      // 2. 单次并发 RTT 同时拉取索引、正文与激活译文，原子切换无空正文闪烁
      const [rawIndex, rawBodies, trResults] = await Promise.all([
        preloadedIndex ? Promise.resolve(preloadedIndex) : fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.index}${revQuery}`),
        needBodies ? fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.bodies}${revQuery}`) : Promise.resolve(null),
        Promise.all(
          activeLocales.map(async (locale) => ({
            locale,
            payload: await fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.translations(locale)}${revQuery}`),
          })),
        ),
      ]);

      if (!isValidLiveContentIndexPayload(rawIndex)) return false;
      if (isValidLiveContentBodiesPayload(rawBodies)) {
        const { applyLiveContentBodies } = await import('../content-bodies');
        applyLiveContentBodies(rawBodies.bodies);
      }
      for (const { locale, payload } of trResults) {
        if (isValidLiveTranslationsPayload(payload)) {
          applyLiveTranslations(locale, payload.items);
        }
      }
      liveOverridden = true;
      applyLiveContentIndex(rawIndex.items as ContentItem[]);

      appliedState = {
        revision: targetRev,
        commitAt: meta?.commitAt ?? rawIndex.commitAt,
        generatedAt: meta?.generatedAt ?? rawIndex.generatedAt,
        recentCommits: meta?.recentCommits ?? [],
        bodiesHash: meta?.bodiesHash ?? appliedState.bodiesHash,
        translationsHashes: meta?.translationsHashes ?? appliedState.translationsHashes,
      };
      return true;
    } catch {
      return false;
    } finally {
      inflight = null;
      setPending(false);
    }
  })();

  inflight = run;
  return run;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** 挂载在 App 顶层：首屏静默对齐 R2 实时快照，切回标签页时自动复查更新。 */
export function LiveContentSync() {
  useEffect(() => {
    const env = (import.meta as { env?: Record<string, string | boolean | undefined> }).env;
    if (env?.VITEST) return;
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const explicitOrigin = typeof env?.VITE_LIVE_CONTENT_ORIGIN === 'string'
      ? env.VITE_LIVE_CONTENT_ORIGIN.trim()
      : '';
    if (!explicitOrigin && isLoopbackHostname(window.location.hostname)) return;

    void syncLiveContent({ force: true });

    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncLiveContent();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return null;
}
