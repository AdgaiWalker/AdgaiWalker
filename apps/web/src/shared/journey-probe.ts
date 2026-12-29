/**
 * 访客行为原子轨迹探针（journey.raw）
 * 职责：严格隔离站主/本地/自动化流量；采集 perf / nav / vis / scroll / act / err 六类原始原子事件；
 * 分块（<= 30 条且 <= 48 KB）通过 sendBeacon / keepalive fetch 静默投递，不做任何写侧预打标。
 */
import {
  JOURNEY_MAX_BATCH,
  JOURNEY_MAX_FLUSH_BYTES,
  JOURNEY_MAX_PROPS_BYTES,
  JOURNEY_MAX_SCROLL_POINTS,
  PUBLIC_API_ROUTES,
  isJourneyActName,
  isJourneySurface,
  type JourneyActName,
  type JourneyAtomicEventInput,
  type JourneyBatchRequest,
  type JourneyEventType,
  type JourneySurface,
} from '@walker/shared/ops';

export const OWNER_IGNORE_KEY = 'walker:owner-ignore';
export const DEBUG_JOURNEY_KEY = 'walker:debug-journey';
export const VISIT_ID_KEY = 'walker:visit-id';

const JOURNEY_ENDPOINT = `/api${PUBLIC_API_ROUTES.journeyEvents}`;
const FLUSH_BATCH_THRESHOLD = 10;
const FLUSH_INTERVAL_MS = 2500;
const SCROLL_THROTTLE_MS = 250;
const LCP_TIMEOUT_MS = 4000;
const QR_OBSERVER_DWELL_MS = 1000;
const QR_OBSERVER_THRESHOLD = 0.5;
const VISIT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const QR_SRC_RE = /(?:^|\/)qr(?:\/|$)/i;

export type InAppBrowserKind = 'wechat' | 'x' | 'other' | 'none';

export interface JourneyActOptions {
  target?: string;
  surface?: JourneySurface;
  clientRequestId?: string;
  slug?: string;
  label?: string;
  path?: string;
}

type ScrollSample = { offsetMs: number; pct: number };

let queue: JourneyAtomicEventInput[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let initialized = false;
let cleanupListeners: (() => void) | null = null;

let currentPath: string | null = null;
let currentNavStartTs = 0;

let scrollPoints: Array<[number, number]> = [];
let lastRecordedScrollPct: number | null = null;
let lastScrollSample: ScrollSample | null = null;
let prevSamplePct: number | null = null;
let prevSampleOffsetMs = 0;
let prevSampleDir = 0;
let lastScrollSampleTime = 0;
let scrollThrottleTimer: ReturnType<typeof setTimeout> | null = null;

let perfEmitted = false;
let latestLcpMs: number | null = null;
let lcpObserver: PerformanceObserver | null = null;
let lcpTimer: ReturnType<typeof setTimeout> | null = null;
let loadListenerCleanup: (() => void) | null = null;

const seenQrViews = new Set<string>();
let qrObserver: IntersectionObserver | null = null;
let qrMutationObserver: MutationObserver | null = null;
const qrPendingTimers = new Map<Element, ReturnType<typeof setTimeout>>();

function safeGetStorage(kind: 'local' | 'session', key: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSetStorage(kind: 'local' | 'session', key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return;
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    store?.setItem(key, value);
  } catch {
    // 隐私模式或禁用存储时静默降级
  }
}

function safeRemoveStorage(kind: 'local' | 'session', key: string): void {
  try {
    if (typeof window === 'undefined') return;
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    store?.removeItem(key);
  } catch {
    // ignore
  }
}

function createUuidLike(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const timePart = Date.now().toString(36);
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 10);
  return `${timePart}-${randA}-${randB}`.slice(0, 64);
}

function getSearchParams(): URLSearchParams | null {
  try {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location?.search ?? '');
  } catch {
    return null;
  }
}

function isOwnerIgnored(): boolean {
  const params = getSearchParams();
  const flag = params?.get('owner_ignore');
  if (flag === '1') {
    safeSetStorage('local', OWNER_IGNORE_KEY, '1');
    return true;
  }
  if (flag === '0') {
    safeRemoveStorage('local', OWNER_IGNORE_KEY);
    return false;
  }
  return safeGetStorage('local', OWNER_IGNORE_KEY) === '1';
}

export function isDebugJourney(): boolean {
  if (typeof window === 'undefined') return false;
  const params = getSearchParams();
  const flag = params?.get('debug_journey');
  if (flag === '1') {
    safeSetStorage('session', DEBUG_JOURNEY_KEY, '1');
    return true;
  }
  if (flag === '0') {
    safeRemoveStorage('session', DEBUG_JOURNEY_KEY);
    return false;
  }
  return safeGetStorage('session', DEBUG_JOURNEY_KEY) === '1';
}

export function isJourneyEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (isOwnerIgnored()) return false;
  const debug = isDebugJourney();
  const hostname = window.location?.hostname ?? '';
  if ((hostname === 'localhost' || hostname === '127.0.0.1') && !debug) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.webdriver === true && !debug) {
    return false;
  }
  return true;
}

export function getJourneyVisitId(): string | null {
  if (!isJourneyEnabled()) return null;
  const existing = safeGetStorage('session', VISIT_ID_KEY);
  if (existing && VISIT_ID_RE.test(existing)) {
    return existing;
  }
  const generated = createUuidLike();
  safeSetStorage('session', VISIT_ID_KEY, generated);
  return generated;
}

export function clampTlsMs(
  nav: Pick<PerformanceNavigationTiming, 'secureConnectionStart' | 'connectEnd'>,
): number {
  if (!(typeof nav.secureConnectionStart === 'number' && nav.secureConnectionStart > 0)) {
    return 0;
  }
  if (!(typeof nav.connectEnd === 'number' && Number.isFinite(nav.connectEnd))) {
    return 0;
  }
  return Math.max(0, Math.round(nav.connectEnd - nav.secureConnectionStart));
}

export function detectInAppBrowser(ua: string): InAppBrowserKind {
  if (/MicroMessenger/i.test(ua)) return 'wechat';
  if (/Twitter/i.test(ua)) return 'x';
  if (/FBAN|FBAV|Instagram|Line|MicroBlog|Weibo|ByteLocale|musical_ly|TikTok|QQ\//i.test(ua)) {
    return 'other';
  }
  return 'none';
}

export function inferJourneySurface(pathname: string): JourneySurface | undefined {
  const normalized = pathname.replace(/^\/en(?=\/|$)/, '') || '/';
  if (normalized === '/') return 'home';
  if (normalized === '/tools') return 'tools';
  if (normalized === '/me') return 'me';
  if (normalized === '/graph') return 'graph';
  if (normalized === '/posts') return 'posts';
  if (normalized.startsWith('/posts/')) return 'article';
  return undefined;
}

function normalizePath(rawPath?: string): string {
  const fallback = typeof window !== 'undefined' ? window.location?.pathname || '/' : '/';
  const input = (rawPath ?? fallback).split(/[?#]/, 1)[0] || '/';
  const withSlash = input.startsWith('/') ? input : `/${input}`;
  return withSlash.slice(0, 256);
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

function truncateString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

export function redactErrText(raw: unknown, maxLen = 240): string {
  let text = '';
  if (raw instanceof Error) {
    text = raw.message || raw.name || 'Error';
  } else if (typeof raw === 'string') {
    text = raw;
  } else if (raw !== null && typeof raw === 'object' && 'message' in raw && typeof (raw as { message?: unknown }).message === 'string') {
    text = (raw as { message: string }).message;
  } else {
    try {
      text = String(raw ?? 'Unknown error');
    } catch {
      text = 'Unknown error';
    }
  }
  return text
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]+/gi, '$1')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(token|password|secret|key)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen) || 'Error';
}

function sanitizeProps(props: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(props);
  if (json.length <= JOURNEY_MAX_PROPS_BYTES) return props;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    copy[k] = typeof v === 'string' ? v.slice(0, 128) : v;
    if (JSON.stringify(copy).length > JOURNEY_MAX_PROPS_BYTES) {
      delete copy[k];
      break;
    }
  }
  return copy;
}

export function compactScrollPoints(
  points: ReadonlyArray<readonly [number, number]>,
  maxPoints = JOURNEY_MAX_SCROLL_POINTS,
): Array<[number, number]> {
  if (points.length <= maxPoints) {
    return points.map(([t, p]) => [Math.max(0, Math.round(t)), Math.min(100, Math.max(0, Math.round(p)))]);
  }
  if (maxPoints <= 2) {
    const first = points[0]!;
    const last = points[points.length - 1]!;
    return maxPoints === 1
      ? [[Math.max(0, Math.round(first[0])), Math.min(100, Math.max(0, Math.round(first[1])))]]
      : [
          [Math.max(0, Math.round(first[0])), Math.min(100, Math.max(0, Math.round(first[1])))],
          [Math.max(0, Math.round(last[0])), Math.min(100, Math.max(0, Math.round(last[1])))],
        ];
  }

  const lastIdx = points.length - 1;
  const inflectionIndices: number[] = [];
  for (let i = 1; i < lastIdx; i += 1) {
    const prevDir = Math.sign(points[i]![1] - points[i - 1]![1]);
    const nextDir = Math.sign(points[i + 1]![1] - points[i]![1]);
    if (prevDir !== 0 && nextDir !== 0 && prevDir !== nextDir) {
      inflectionIndices.push(i);
    }
  }

  const chosen = new Set<number>([0, lastIdx]);
  if (inflectionIndices.length <= maxPoints - 2) {
    for (const idx of inflectionIndices) chosen.add(idx);
    const remaining = maxPoints - chosen.size;
    if (remaining > 0) {
      const candidates: number[] = [];
      for (let i = 1; i < lastIdx; i += 1) {
        if (!chosen.has(i)) candidates.push(i);
      }
      for (let k = 0; k < remaining && k < candidates.length; k += 1) {
        const pickPos = Math.floor(((k + 1) * candidates.length) / (remaining + 1));
        chosen.add(candidates[pickPos]!);
      }
    }
  } else {
    const slots = maxPoints - 2;
    for (let k = 0; k < slots; k += 1) {
      const pickPos = Math.floor((k * inflectionIndices.length) / slots);
      chosen.add(inflectionIndices[pickPos]!);
    }
  }

  return Array.from(chosen)
    .sort((a, b) => a - b)
    .slice(0, maxPoints)
    .map((idx) => {
      const [t, p] = points[idx]!;
      return [Math.max(0, Math.round(t)), Math.min(100, Math.max(0, Math.round(p)))];
    });
}

export function splitJourneyBatches(
  visitId: string,
  events: readonly JourneyAtomicEventInput[],
  debug: boolean,
): JourneyBatchRequest[] {
  if (events.length === 0) return [];
  const batches: JourneyBatchRequest[] = [];
  let current: JourneyAtomicEventInput[] = [];

  const makePayload = (chunk: JourneyAtomicEventInput[]): JourneyBatchRequest => ({
    visitId,
    ...(debug ? { debug: true } : {}),
    events: chunk,
  });

  for (const event of events) {
    const candidate = [...current, event];
    const candidateBytes = utf8ByteLength(JSON.stringify(makePayload(candidate)));
    if (candidate.length > JOURNEY_MAX_BATCH || candidateBytes > JOURNEY_MAX_FLUSH_BYTES) {
      if (current.length > 0) {
        batches.push(makePayload(current));
        current = [];
      }
      const singlePayload = makePayload([event]);
      if (utf8ByteLength(JSON.stringify(singlePayload)) <= JOURNEY_MAX_FLUSH_BYTES) {
        current = [event];
      } else {
        const trimmedEvent: JourneyAtomicEventInput = {
          ...event,
          props: {},
        };
        if (utf8ByteLength(JSON.stringify(makePayload([trimmedEvent]))) <= JOURNEY_MAX_FLUSH_BYTES) {
          current = [trimmedEvent];
        }
      }
    } else {
      current = candidate;
    }
  }

  if (current.length > 0) {
    batches.push(makePayload(current));
  }
  return batches;
}

function sendBatch(payload: JourneyBatchRequest): void {
  let json: string;
  try {
    json = JSON.stringify(payload);
  } catch {
    return;
  }

  let beaconQueued = false;
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && typeof Blob !== 'undefined') {
    try {
      beaconQueued = navigator.sendBeacon(
        JOURNEY_ENDPOINT,
        new Blob([json], { type: 'application/json' }),
      );
    } catch {
      beaconQueued = false;
    }
  }

  if (!beaconQueued && typeof fetch === 'function') {
    try {
      void fetch(JOURNEY_ENDPOINT, {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: json,
      }).catch(() => {});
    } catch {
      // 静默丢弃传输异常，绝不阻塞 UI
    }
  }
}

function clearFlushTimer(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

export function flushJourneyQueue(): void {
  clearFlushTimer();
  if (queue.length === 0) return;
  const visitId = getJourneyVisitId();
  if (!visitId) {
    queue = [];
    return;
  }
  const pending = queue;
  queue = [];
  const debug = isDebugJourney();
  const batches = splitJourneyBatches(visitId, pending, debug);
  for (const batch of batches) {
    sendBatch(batch);
  }
}

function scheduleFlush(): void {
  if (queue.length >= FLUSH_BATCH_THRESHOLD) {
    flushJourneyQueue();
    return;
  }
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushJourneyQueue();
    }, FLUSH_INTERVAL_MS);
  }
}

function enqueueEvent(
  type: JourneyEventType,
  props: Record<string, unknown>,
  rawPath?: string,
): void {
  if (!isJourneyEnabled()) return;
  const visitId = getJourneyVisitId();
  if (!visitId) return;
  const event: JourneyAtomicEventInput = {
    eventId: createUuidLike(),
    type,
    clientTs: Date.now(),
    path: normalizePath(rawPath),
    props: sanitizeProps(props),
  };
  queue.push(event);
  scheduleFlush();
}

function resetScrollTracker(navTs: number): void {
  if (scrollThrottleTimer !== null) {
    clearTimeout(scrollThrottleTimer);
    scrollThrottleTimer = null;
  }
  currentNavStartTs = navTs;
  scrollPoints = [];
  lastRecordedScrollPct = null;
  lastScrollSample = null;
  prevSamplePct = null;
  prevSampleOffsetMs = 0;
  prevSampleDir = 0;
  lastScrollSampleTime = 0;
}

export function flushScrollTrajectory(): void {
  if (currentPath === null) return;
  if (scrollPoints.length === 0 && lastScrollSample === null) return;
  if (lastScrollSample) {
    const tail = scrollPoints[scrollPoints.length - 1];
    if (!tail || tail[1] !== lastScrollSample.pct || tail[0] !== lastScrollSample.offsetMs) {
      scrollPoints.push([lastScrollSample.offsetMs, lastScrollSample.pct]);
    }
  }
  if (scrollPoints.length > 0) {
    const points = compactScrollPoints(scrollPoints, JOURNEY_MAX_SCROLL_POINTS);
    enqueueEvent('scroll', { points }, currentPath);
  }
  resetScrollTracker(Date.now());
}

export function recordScrollSampleAt(scrollPct: number, now = Date.now()): void {
  const pct = Math.min(100, Math.max(0, Math.round(scrollPct)));
  const offsetMs = Math.max(0, Math.round(now - currentNavStartTs));
  if (lastRecordedScrollPct === null) {
    scrollPoints.push([offsetMs, pct]);
    lastRecordedScrollPct = pct;
    prevSamplePct = pct;
    prevSampleOffsetMs = offsetMs;
    lastScrollSample = { offsetMs, pct };
    return;
  }

  const prevPct = prevSamplePct ?? pct;
  const stepDelta = pct - prevPct;
  const dir = Math.sign(stepDelta);

  if (prevSampleDir !== 0 && dir !== 0 && dir !== prevSampleDir) {
    const tail = scrollPoints[scrollPoints.length - 1];
    if (!tail || tail[0] !== prevSampleOffsetMs || tail[1] !== prevPct) {
      scrollPoints.push([prevSampleOffsetMs, prevPct]);
      lastRecordedScrollPct = prevPct;
    }
  }

  if (
    Math.abs(pct - lastRecordedScrollPct) >= 10 ||
    (pct >= 90 && lastRecordedScrollPct < 90) ||
    (pct === 100 && lastRecordedScrollPct < 100)
  ) {
    const tail = scrollPoints[scrollPoints.length - 1];
    if (!tail || tail[0] !== offsetMs || tail[1] !== pct) {
      scrollPoints.push([offsetMs, pct]);
      lastRecordedScrollPct = pct;
    }
  }

  prevSamplePct = pct;
  prevSampleOffsetMs = offsetMs;
  if (dir !== 0) prevSampleDir = dir;
  lastScrollSample = { offsetMs, pct };
}

function readViewportScrollPct(): number | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const doc = document.documentElement;
  const body = document.body;
  const scrollHeight = Math.max(doc?.scrollHeight ?? 0, body?.scrollHeight ?? 0);
  const clientHeight = window.innerHeight || doc?.clientHeight || 0;
  const scrollable = Math.max(0, scrollHeight - clientHeight);
  if (scrollable <= 0) return null;
  const scrollY = window.scrollY ?? doc?.scrollTop ?? 0;
  return Math.min(100, Math.max(0, Math.round((scrollY / scrollable) * 100)));
}

function handleScrollEvent(): void {
  if (!isJourneyEnabled() || currentPath === null) return;
  const now = Date.now();
  const elapsed = now - lastScrollSampleTime;
  const runSample = () => {
    lastScrollSampleTime = Date.now();
    const pct = readViewportScrollPct();
    if (pct !== null) {
      recordScrollSampleAt(pct, lastScrollSampleTime);
    }
  };
  if (elapsed >= SCROLL_THROTTLE_MS) {
    if (scrollThrottleTimer !== null) {
      clearTimeout(scrollThrottleTimer);
      scrollThrottleTimer = null;
    }
    runSample();
    return;
  }
  if (scrollThrottleTimer === null) {
    scrollThrottleTimer = setTimeout(() => {
      scrollThrottleTimer = null;
      runSample();
    }, SCROLL_THROTTLE_MS - elapsed);
  }
}

export function trackJourneyNav(pathname: string): void {
  if (!isJourneyEnabled()) return;
  const nextPath = normalizePath(pathname);
  if (currentPath === nextPath) return;
  if (currentPath !== null) {
    flushScrollTrajectory();
  }
  const fromPath = currentPath;
  currentPath = nextPath;
  resetScrollTracker(Date.now());
  enqueueEvent('nav', { path: nextPath, fromPath }, nextPath);
  refreshJourneyQrObserver();
}

export function trackJourneyAct(action: JourneyActName, options: JourneyActOptions = {}): void {
  if (!isJourneyEnabled() || !isJourneyActName(action)) return;
  const path = normalizePath(options.path);
  const surface = options.surface && isJourneySurface(options.surface)
    ? options.surface
    : inferJourneySurface(path);
  const props: Record<string, unknown> = { action };
  const target = truncateString(options.target, 256);
  const clientRequestId = truncateString(options.clientRequestId, 80);
  const slug = truncateString(options.slug, 128);
  const label = truncateString(options.label, 128);
  if (target) props.target = target;
  if (surface) props.surface = surface;
  if (clientRequestId) props.clientRequestId = clientRequestId;
  if (slug) props.slug = slug;
  if (label) props.label = label;
  enqueueEvent('act', props, path);
}

export function isQrImageSrc(src: string): boolean {
  if (!src) return false;
  try {
    const pathname = new URL(src, 'https://iwalk.pro').pathname;
    return QR_SRC_RE.test(pathname);
  } catch {
    return QR_SRC_RE.test(src);
  }
}

export function trackJourneyQrView(src: string, surface?: JourneySurface): void {
  if (!isJourneyEnabled() || !isQrImageSrc(src)) return;
  const visitId = getJourneyVisitId();
  if (!visitId) return;
  let normalizedSrc = src.trim();
  try {
    const parsed = new URL(normalizedSrc, window.location?.origin || 'https://iwalk.pro');
    normalizedSrc = parsed.pathname;
  } catch {
    // keep raw string
  }
  const dedupKey = `${visitId}:${normalizedSrc}`;
  if (seenQrViews.has(dedupKey)) return;
  seenQrViews.add(dedupKey);
  trackJourneyAct('qr_view', {
    target: normalizedSrc.slice(0, 256),
    surface,
  });
}

function collectPerfProps(): Record<string, unknown> {
  const props: Record<string, unknown> = {
    viewport: typeof window !== 'undefined' && window.innerWidth < 768 ? 'mobile' : 'desktop',
    inAppBrowser: typeof navigator !== 'undefined' ? detectInAppBrowser(navigator.userAgent ?? '') : 'none',
  };

  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav) {
      if (Number.isFinite(nav.domainLookupEnd - nav.domainLookupStart)) {
        props.dnsMs = Math.max(0, Math.round(nav.domainLookupEnd - nav.domainLookupStart));
      }
      props.tlsMs = clampTlsMs(nav);
      if (Number.isFinite(nav.responseStart - nav.requestStart) && nav.requestStart >= 0) {
        props.ttfbMs = Math.max(0, Math.round(nav.responseStart - nav.requestStart));
      }
      if (Number.isFinite(nav.domContentLoadedEventEnd - nav.startTime) && nav.domContentLoadedEventEnd > 0) {
        props.domReadyMs = Math.max(0, Math.round(nav.domContentLoadedEventEnd - nav.startTime));
      }
    }
  }

  if (latestLcpMs !== null && Number.isFinite(latestLcpMs)) {
    props.lcpMs = Math.max(0, Math.round(latestLcpMs));
  }

  if (typeof document !== 'undefined' && document.referrer) {
    try {
      const host = new URL(document.referrer).hostname.trim().slice(0, 128);
      if (host) props.referrerHost = host;
    } catch {
      // ignore invalid referrer
    }
  }

  const params = getSearchParams();
  if (params) {
    const utmSource = truncateString(params.get('utm_source'), 64);
    const utmMedium = truncateString(params.get('utm_medium'), 64);
    const utmCampaign = truncateString(params.get('utm_campaign'), 64);
    if (utmSource) props.utmSource = utmSource;
    if (utmMedium) props.utmMedium = utmMedium;
    if (utmCampaign) props.utmCampaign = utmCampaign;
  }

  return props;
}

function emitPerfOnce(): void {
  if (perfEmitted) return;
  perfEmitted = true;
  if (lcpTimer !== null) {
    clearTimeout(lcpTimer);
    lcpTimer = null;
  }
  if (lcpObserver) {
    try {
      lcpObserver.disconnect();
    } catch {
      // ignore
    }
    lcpObserver = null;
  }
  if (loadListenerCleanup) {
    loadListenerCleanup();
    loadListenerCleanup = null;
  }
  enqueueEvent('perf', collectPerfProps());
}

function startPerfObserver(): void {
  if (perfEmitted || typeof window === 'undefined') return;
  if (typeof PerformanceObserver === 'function') {
    try {
      lcpObserver = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last && Number.isFinite(last.startTime)) {
          latestLcpMs = last.startTime;
        }
      });
      lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
    } catch {
      lcpObserver = null;
    }
  }

  const scheduleAfterLoad = () => {
    if (perfEmitted || lcpTimer !== null) return;
    lcpTimer = setTimeout(() => {
      lcpTimer = null;
      emitPerfOnce();
    }, LCP_TIMEOUT_MS);
  };

  if (typeof document !== 'undefined' && document.readyState === 'complete') {
    scheduleAfterLoad();
  } else {
    const onLoad = () => scheduleAfterLoad();
    window.addEventListener('load', onLoad, { once: true });
    loadListenerCleanup = () => window.removeEventListener('load', onLoad);
  }
}

function clearQrPendingTimer(el: Element): void {
  const existing = qrPendingTimers.get(el);
  if (existing !== undefined) {
    clearTimeout(existing);
    qrPendingTimers.delete(el);
  }
}

export function refreshJourneyQrObserver(): void {
  if (!initialized || !isJourneyEnabled()) return;
  if (typeof document === 'undefined' || typeof IntersectionObserver !== 'function') return;

  if (!qrObserver) {
    qrObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const img = entry.target as HTMLImageElement;
          const src = img.dataset?.lightboxSrc || img.getAttribute('src') || img.currentSrc || '';
          if (!isQrImageSrc(src)) continue;
          if (entry.isIntersecting && entry.intersectionRatio >= QR_OBSERVER_THRESHOLD) {
            if (!qrPendingTimers.has(img)) {
              const timer = setTimeout(() => {
                qrPendingTimers.delete(img);
                trackJourneyQrView(src);
              }, QR_OBSERVER_DWELL_MS);
              qrPendingTimers.set(img, timer);
            }
          } else {
            clearQrPendingTimer(img);
          }
        }
      },
      { threshold: [QR_OBSERVER_THRESHOLD] },
    );
  }

  const imgs = document.querySelectorAll<HTMLImageElement>('img');
  imgs.forEach((img) => {
    const src = img.dataset?.lightboxSrc || img.getAttribute('src') || img.currentSrc || '';
    if (isQrImageSrc(src)) {
      qrObserver?.observe(img);
    }
  });
}

function handleDocumentClick(event: MouseEvent): void {
  if (!isJourneyEnabled()) return;
  const target = event.target as HTMLElement | null;
  if (!target || typeof target.closest !== 'function') return;
  const anchor = target.closest<HTMLAnchorElement>('a[href]');
  if (!anchor) return;
  const rawHref = anchor.getAttribute('href')?.trim() ?? '';
  if (!rawHref || rawHref.startsWith('#') || /^(?:mailto|tel|javascript):/i.test(rawHref)) {
    return;
  }
  let resolved: URL;
  try {
    resolved = new URL(rawHref, window.location.origin);
  } catch {
    return;
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;

  if (resolved.origin === window.location.origin) {
    const nextRelative = `${resolved.pathname}${resolved.search}`;
    const currentRelative = `${window.location.pathname}${window.location.search}`;
    if (nextRelative !== currentRelative) {
      trackJourneyAct('internal_link', { target: nextRelative });
    }
  } else {
    trackJourneyAct('outbound_link', { target: resolved.href });
  }
}

function handleWindowError(event: ErrorEvent): void {
  if (!isJourneyEnabled()) return;
  let source: string | undefined;
  if (event.filename) {
    try {
      source = new URL(event.filename, window.location.origin).pathname.slice(0, 128);
    } catch {
      source = event.filename.slice(0, 128);
    }
  }
  enqueueEvent('err', {
    kind: 'onerror',
    message: redactErrText(event.error ?? event.message, 240),
    ...(source ? { source } : {}),
    ...(typeof event.lineno === 'number' && event.lineno >= 0 ? { line: Math.round(event.lineno) } : {}),
    ...(typeof event.colno === 'number' && event.colno >= 0 ? { col: Math.round(event.colno) } : {}),
  });
}

function handleUnhandledRejection(event: PromiseRejectionEvent): void {
  if (!isJourneyEnabled()) return;
  enqueueEvent('err', {
    kind: 'unhandledrejection',
    message: redactErrText(event.reason, 240),
  });
}

function handleVisibilityOrHide(reason: 'visibilitychange' | 'pagehide'): void {
  if (!isJourneyEnabled()) return;
  const state: 'visible' | 'hidden' =
    reason === 'pagehide' || document.visibilityState === 'hidden' ? 'hidden' : 'visible';

  enqueueEvent('vis', { state, reason });
  if (state === 'hidden') {
    emitPerfOnce();
    flushScrollTrajectory();
    flushJourneyQueue();
  }
}

export function initJourneyProbe(): () => void {
  if (!isJourneyEnabled() || typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  if (initialized) {
    return () => cleanupListeners?.();
  }
  initialized = true;
  if (currentNavStartTs === 0) currentNavStartTs = Date.now();
  getJourneyVisitId();

  startPerfObserver();

  const onVisibilityChange = () => handleVisibilityOrHide('visibilitychange');
  const onPageHide = () => handleVisibilityOrHide('pagehide');

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('scroll', handleScrollEvent, { passive: true });
  document.addEventListener('click', handleDocumentClick, true);
  window.addEventListener('error', handleWindowError);
  window.addEventListener('unhandledrejection', handleUnhandledRejection);

  refreshJourneyQrObserver();
  if (typeof MutationObserver === 'function' && document.body) {
    qrMutationObserver = new MutationObserver(() => refreshJourneyQrObserver());
    qrMutationObserver.observe(document.body, { childList: true, subtree: true });
  }

  const teardown = () => {
    if (!initialized) return;
    initialized = false;
    cleanupListeners = null;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('scroll', handleScrollEvent);
    document.removeEventListener('click', handleDocumentClick, true);
    window.removeEventListener('error', handleWindowError);
    window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    qrObserver?.disconnect();
    qrObserver = null;
    qrMutationObserver?.disconnect();
    qrMutationObserver = null;
    for (const timer of qrPendingTimers.values()) clearTimeout(timer);
    qrPendingTimers.clear();
    if (lcpTimer !== null) {
      clearTimeout(lcpTimer);
      lcpTimer = null;
    }
    lcpObserver?.disconnect();
    lcpObserver = null;
    loadListenerCleanup?.();
    loadListenerCleanup = null;
    if (scrollThrottleTimer !== null) {
      clearTimeout(scrollThrottleTimer);
      scrollThrottleTimer = null;
    }
    clearFlushTimer();
  };

  cleanupListeners = teardown;
  return teardown;
}

export function resetJourneyProbeForTest(): void {
  cleanupListeners?.();
  queue = [];
  currentPath = null;
  currentNavStartTs = 0;
  resetScrollTracker(0);
  perfEmitted = false;
  latestLcpMs = null;
  seenQrViews.clear();
}
