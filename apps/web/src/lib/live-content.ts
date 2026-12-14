/**
 * R2 实时公开内容热同步器（浏览器端）。
 * 策略：
 * 1) 静态打包内容零延迟首屏呈现；
 * 2) 启动与切回标签页时，后台静默 GET `${LIVE_CONTENT_ORIGIN}/live/content-index.json`（no-store，无 CORS 预检）；
 * 3) 仅当 R2 revision 确实比当前打包/已应用版本更新时，才拉取正文与译文包并触发 React 无刷新重渲染；
 * 4) R2 不可用或离线时静默回退静态内容，绝不报错打断阅读。
 */
import { useEffect, useSyncExternalStore } from 'react';
import {
  isLiveRevisionNewer,
  isValidLiveContentBodiesPayload,
  isValidLiveContentIndexPayload,
  isValidLiveTranslationsPayload,
  LIVE_CONTENT_KEYS,
  LIVE_CONTENT_ORIGIN,
  SECONDARY_LOCALES,
} from '@walker/shared';
import { applyLiveContentIndex, type ContentItem } from '../content';
import buildMeta from '../generated/build-meta.json';
import { applyLiveTranslations, hasLoadedTranslations } from '../i18n/translations';

const SYNC_TIMEOUT_MS = 3_500;
const VISIBILITY_RECHECK_COOLDOWN_MS = 4_000;

interface RevisionState {
  revision: string | null;
  commitAt: string | null;
  generatedAt: string | null;
}

const staticBuildState: RevisionState = {
  revision: typeof buildMeta?.gitCommit === 'string' ? buildMeta.gitCommit : null,
  commitAt: typeof buildMeta?.commitAt === 'string' ? buildMeta.commitAt : null,
  generatedAt: typeof buildMeta?.generatedAt === 'string' ? buildMeta.generatedAt : null,
};

let appliedState: RevisionState = { ...staticBuildState };
let pending = false;
let lastCheckedAt = 0;
let inflight: Promise<boolean> | null = null;
const pendingListeners = new Set<() => void>();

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

export function resetLiveContentSyncStateForTest(overrideBuild?: RevisionState): void {
  appliedState = overrideBuild ? { ...overrideBuild } : { ...staticBuildState };
  lastCheckedAt = 0;
  inflight = null;
  setPending(false);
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
      const indexUrl = `${origin}/${LIVE_CONTENT_KEYS.index}`;
      const rawIndex = await fetchJsonWithTimeout(indexUrl);
      if (!isValidLiveContentIndexPayload(rawIndex)) return false;
      if (!isLiveRevisionNewer(rawIndex, appliedState)) return false;

      // 1. 立即切换索引（首页、目录与删除下架立刻生效）
      applyLiveContentIndex(rawIndex.items as ContentItem[]);

      // 2. 拉取同 revision 正文包（及已激活语言的译文包）
      const revQuery = `?rev=${encodeURIComponent(rawIndex.revision)}`;
      const bodiesPromise = fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.bodies}${revQuery}`);
      const activeLocales = SECONDARY_LOCALES.filter(
        (loc) =>
          hasLoadedTranslations(loc) ||
          (typeof window !== 'undefined' && window.location.pathname.startsWith(`/${loc}`)),
      );
      const trPromises = activeLocales.map(async (locale) => ({
        locale,
        payload: await fetchJsonWithTimeout(`${origin}/${LIVE_CONTENT_KEYS.translations(locale)}${revQuery}`),
      }));

      const [rawBodies, trResults] = await Promise.all([bodiesPromise, Promise.all(trPromises)]);
      if (isValidLiveContentBodiesPayload(rawBodies) && rawBodies.revision === rawIndex.revision) {
        const { applyLiveContentBodies } = await import('../content-bodies');
        applyLiveContentBodies(rawBodies.bodies);
      }
      for (const { locale, payload } of trResults) {
        if (isValidLiveTranslationsPayload(payload) && payload.revision === rawIndex.revision) {
          applyLiveTranslations(locale, payload.items);
        }
      }

      appliedState = {
        revision: rawIndex.revision,
        commitAt: rawIndex.commitAt,
        generatedAt: rawIndex.generatedAt,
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

/** 挂载在 App 顶层：首屏静默对齐 R2 实时快照，切回标签页时自动复查更新。 */
export function LiveContentSync() {
  useEffect(() => {
    if ((import.meta as { env?: { VITEST?: unknown } }).env?.VITEST) return;
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;

    void syncLiveContent({ force: true });

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void syncLiveContent();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return null;
}
