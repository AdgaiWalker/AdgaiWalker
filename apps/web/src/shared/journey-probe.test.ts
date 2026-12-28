import { createElement, useRef } from 'react';
import { fireEvent, render, renderHook, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JOURNEY_MAX_BATCH,
  JOURNEY_MAX_FLUSH_BYTES,
  JOURNEY_MAX_SCROLL_POINTS,
  type JourneyAtomicEventInput,
  type JourneyBatchRequest,
} from '@walker/shared/ops';
import { publicApi } from '../api/public-api';
import { ArticleMediaEnhancer } from '../components/article/ArticleMediaEnhancer';
import { OmniBarModal } from '../components/ui/OmniBarModal';
import { useAssistant } from '../hooks/useAssistant';
import { ToolsPage } from '../pages/ToolsPage';
import {
  DEBUG_JOURNEY_KEY,
  OWNER_IGNORE_KEY,
  VISIT_ID_KEY,
  clampTlsMs,
  compactScrollPoints,
  detectInAppBrowser,
  flushJourneyQueue,
  flushScrollTrajectory,
  getJourneyVisitId,
  initJourneyProbe,
  isDebugJourney,
  isJourneyEnabled,
  recordScrollSampleAt,
  resetJourneyProbeForTest,
  splitJourneyBatches,
  trackJourneyAct,
  trackJourneyNav,
  trackJourneyQrView,
} from './journey-probe';

const originalLocation = window.location;
const originalWebdriverDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'webdriver');
const originalSendBeacon = navigator.sendBeacon;
const originalIntersectionObserver = globalThis.IntersectionObserver;
const originalPerformanceObserver = globalThis.PerformanceObserver;

function setTestLocation(url: string) {
  const parsed = new URL(url);
  Object.defineProperty(window, 'location', {
    value: {
      ...originalLocation,
      href: parsed.href,
      origin: parsed.origin,
      hostname: parsed.hostname,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    configurable: true,
  });
}

function setWebdriver(value: boolean) {
  Object.defineProperty(window.navigator, 'webdriver', {
    value,
    configurable: true,
  });
}

function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('blob-read-error'));
    reader.readAsText(blob);
  });
}

function readBeacons(spy: ReturnType<typeof vi.fn>): Promise<JourneyBatchRequest[]> {
  return Promise.all(
    spy.mock.calls.map(async ([, body]) => {
      if (body instanceof Blob) {
        const text = await readBlobText(body);
        return JSON.parse(text) as JourneyBatchRequest;
      }
      return JSON.parse(String(body)) as JourneyBatchRequest;
    }),
  );
}

describe('journey-probe 隔离、身份、分块、六类原子事件与微漏斗', () => {
  beforeEach(() => {
    resetJourneyProbeForTest();
    window.localStorage.clear();
    window.sessionStorage.clear();
    setTestLocation('https://www.iwalk.pro/');
    setWebdriver(false);
    vi.useRealTimers();
  });

  afterEach(() => {
    resetJourneyProbeForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', { value: originalLocation, configurable: true });
    if (originalWebdriverDescriptor) {
      Object.defineProperty(window.navigator, 'webdriver', originalWebdriverDescriptor);
    } else {
      delete (window.navigator as { webdriver?: unknown }).webdriver;
    }
    Object.defineProperty(navigator, 'sendBeacon', {
      value: originalSendBeacon,
      configurable: true,
      writable: true,
    });
    globalThis.IntersectionObserver = originalIntersectionObserver;
    globalThis.PerformanceObserver = originalPerformanceObserver;
  });

  it('owner_ignore=1 永久关闭采集，owner_ignore=0 恢复', () => {
    expect(isJourneyEnabled()).toBe(true);

    setTestLocation('https://www.iwalk.pro/?owner_ignore=1');
    expect(isJourneyEnabled()).toBe(false);
    expect(window.localStorage.getItem(OWNER_IGNORE_KEY)).toBe('1');
    expect(getJourneyVisitId()).toBeNull();

    setTestLocation('https://www.iwalk.pro/');
    expect(isJourneyEnabled()).toBe(false);

    setTestLocation('https://www.iwalk.pro/?owner_ignore=0');
    expect(isJourneyEnabled()).toBe(true);
    expect(window.localStorage.getItem(OWNER_IGNORE_KEY)).toBeNull();
    expect(getJourneyVisitId()).toMatch(/^[a-zA-Z0-9_-]{8,64}$/);
  });

  it('localhost / 127.0.0.1 默认禁用，?debug_journey=1 开启并沿会话保留，?debug_journey=0 清除', () => {
    setTestLocation('http://localhost:5173/');
    expect(isDebugJourney()).toBe(false);
    expect(isJourneyEnabled()).toBe(false);

    setTestLocation('http://127.0.0.1:5173/');
    expect(isJourneyEnabled()).toBe(false);

    setTestLocation('http://localhost:5173/?debug_journey=1');
    expect(isDebugJourney()).toBe(true);
    expect(isJourneyEnabled()).toBe(true);
    expect(window.sessionStorage.getItem(DEBUG_JOURNEY_KEY)).toBe('1');

    setTestLocation('http://localhost:5173/posts/design-principles');
    expect(isDebugJourney()).toBe(true);
    expect(isJourneyEnabled()).toBe(true);

    setTestLocation('http://localhost:5173/?debug_journey=0');
    expect(isDebugJourney()).toBe(false);
    expect(isJourneyEnabled()).toBe(false);
  });

  it('navigator.webdriver=true 默认禁用，仅 debug_journey=1 时放行', () => {
    setWebdriver(true);
    setTestLocation('https://www.iwalk.pro/');
    expect(isJourneyEnabled()).toBe(false);
    expect(getJourneyVisitId()).toBeNull();

    setTestLocation('https://www.iwalk.pro/?debug_journey=1');
    expect(isJourneyEnabled()).toBe(true);
    expect(getJourneyVisitId()).toBeTruthy();
  });

  it('visitId 持久化于 sessionStorage，且 48KB 与 30 条上限自动分块', () => {
    const id1 = getJourneyVisitId();
    const id2 = getJourneyVisitId();
    expect(id1).toBeTruthy();
    expect(id1).toBe(id2);
    expect(window.sessionStorage.getItem(VISIT_ID_KEY)).toBe(id1);

    const events35: JourneyAtomicEventInput[] = Array.from({ length: 35 }, (_, idx) => ({
      eventId: `evt-count-${idx}-12345678`,
      type: 'act',
      clientTs: 1700000000000 + idx,
      path: '/posts/a',
      props: { action: 'copy', label: 'k' },
    }));
    const countBatches = splitJourneyBatches(id1!, events35, false);
    expect(countBatches).toHaveLength(2);
    expect(countBatches[0]!.events).toHaveLength(JOURNEY_MAX_BATCH);
    expect(countBatches[1]!.events).toHaveLength(5);

    const bigText = '汉'.repeat(650); // ~1950 bytes UTF-8
    const eventsLargeBytes: JourneyAtomicEventInput[] = Array.from({ length: 30 }, (_, idx) => ({
      eventId: `evt-byte-${idx}-12345678`,
      type: 'act',
      clientTs: 1700000000000 + idx,
      path: '/posts/a',
      props: { action: 'outbound_link', target: bigText },
    }));
    const byteBatches = splitJourneyBatches(id1!, eventsLargeBytes, true);
    expect(byteBatches.length).toBeGreaterThan(1);
    for (const batch of byteBatches) {
      expect(batch.debug).toBe(true);
      expect(batch.events.length).toBeLessThanOrEqual(JOURNEY_MAX_BATCH);
      const bytes = new TextEncoder().encode(JSON.stringify(batch)).length;
      expect(bytes).toBeLessThanOrEqual(JOURNEY_MAX_FLUSH_BYTES);
    }
  });

  it('sendBeacon 失败时自动回落 keepalive fetch，且在 10 条 / 2500ms / hidden 时刷盘', async () => {
    vi.useFakeTimers();
    const beaconSpy = vi.fn(() => false);
    Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true });
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 202 }));
    vi.stubGlobal('fetch', fetchSpy);

    const cleanup = initJourneyProbe();
    trackJourneyNav('/');
    trackJourneyAct('internal_link', { target: '/posts' });
    expect(beaconSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2500);
    expect(beaconSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/journey-events',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        keepalive: true,
      }),
    );

    // >= 10 条立即刷盘
    for (let i = 0; i < 10; i += 1) {
      trackJourneyAct('copy', { label: `item-${i}` });
    }
    expect(beaconSpy).toHaveBeenCalledTimes(2);
    cleanup();
  });

  it('clampTlsMs 归零与 inAppBrowser 分类正确，且 perf/vis/err 按规范上报', async () => {
    expect(clampTlsMs({ secureConnectionStart: 0, connectEnd: 120 })).toBe(0);
    expect(clampTlsMs({ secureConnectionStart: -1, connectEnd: 120 })).toBe(0);
    expect(clampTlsMs({ secureConnectionStart: 50.2, connectEnd: 92.8 })).toBe(43);

    expect(detectInAppBrowser('Mozilla/5.0 MicroMessenger/8.0.40')).toBe('wechat');
    expect(detectInAppBrowser('Mozilla/5.0 Twitter for iPhone')).toBe('x');
    expect(detectInAppBrowser('Mozilla/5.0 Instagram 300.0')).toBe('other');
    expect(detectInAppBrowser('Mozilla/5.0 Chrome/126.0')).toBe('none');

    const beaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true });

    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type: string) => {
      if (type === 'navigation') {
        return [
          {
            startTime: 0,
            domainLookupStart: 10,
            domainLookupEnd: 22,
            requestStart: 30,
            responseStart: 140,
            secureConnectionStart: 0,
            connectEnd: 30,
            domContentLoadedEventEnd: 420,
          } as unknown as PerformanceEntry,
        ];
      }
      return [];
    });

    class FakePerfObserver {
      private cb: PerformanceObserverCallback;
      constructor(cb: PerformanceObserverCallback) {
        this.cb = cb;
      }
      observe() {
        this.cb(
          {
            getEntries: () => [{ startTime: 812.4 } as PerformanceEntry],
          } as PerformanceObserverEntryList,
          this as unknown as PerformanceObserver,
        );
      }
      disconnect() {}
    }
    globalThis.PerformanceObserver = FakePerfObserver as unknown as typeof PerformanceObserver;

    const cleanup = initJourneyProbe();
    trackJourneyNav('/posts/design-principles');
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'Crash at https://www.iwalk.pro/secret?token=abc123',
        filename: 'https://www.iwalk.pro/assets/app.js',
        lineno: 12,
        colno: 4,
      }),
    );

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));

    const batches = await readBeacons(beaconSpy);
    const events = batches.flatMap((b) => b.events);
    const perfEvent = events.find((e) => e.type === 'perf');
    const visEvent = events.find((e) => e.type === 'vis');
    const errEvent = events.find((e) => e.type === 'err');

    expect(perfEvent?.props).toMatchObject({
      dnsMs: 12,
      tlsMs: 0,
      ttfbMs: 110,
      domReadyMs: 420,
      lcpMs: 812,
    });
    expect(visEvent?.props).toEqual({ state: 'hidden', reason: 'visibilitychange' });
    expect(errEvent?.props).toMatchObject({
      kind: 'onerror',
      source: '/assets/app.js',
      line: 12,
      col: 4,
    });
    expect(String(errEvent?.props.message)).not.toContain('token=abc123');
    cleanup();
  });

  it('scroll 拐点轨迹在 <= 16 点上限内保留上下折返拐点', () => {
    const zigzag: Array<[number, number]> = Array.from({ length: 30 }, (_, i) => [
      i * 300,
      i % 2 === 0 ? 15 + (i % 6) * 5 : 75 - (i % 5) * 4,
    ]);
    const compacted = compactScrollPoints(zigzag, JOURNEY_MAX_SCROLL_POINTS);
    expect(compacted.length).toBeLessThanOrEqual(JOURNEY_MAX_SCROLL_POINTS);
    expect(compacted[0]).toEqual([0, 15]);
    expect(compacted[compacted.length - 1]).toEqual(zigzag[zigzag.length - 1]);
    // 验证保留了向下与向上的折返符号变化
    const diffs = compacted.slice(1).map((pt, idx) => Math.sign(pt[1] - compacted[idx]![1]));
    expect(diffs).toContain(1);
    expect(diffs).toContain(-1);

    const beaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true });
    const cleanup = initJourneyProbe();
    trackJourneyNav('/posts/design-principles');
    const base = Date.now();
    recordScrollSampleAt(10, base + 500);
    recordScrollSampleAt(40, base + 1200);
    recordScrollSampleAt(75, base + 2000);
    recordScrollSampleAt(30, base + 3000);
    recordScrollSampleAt(85, base + 4000);
    flushScrollTrajectory();
    flushJourneyQueue();

    return readBeacons(beaconSpy).then((batches) => {
      const scrollEvt = batches.flatMap((b) => b.events).find((e) => e.type === 'scroll');
      expect(scrollEvt).toBeTruthy();
      const pts = scrollEvt!.props.points as Array<[number, number]>;
      expect(pts.length).toBeLessThanOrEqual(JOURNEY_MAX_SCROLL_POINTS);
      expect(pts.map((p) => p[1])).toEqual(expect.arrayContaining([10, 75, 30, 85]));
      cleanup();
    });
  });

  it('qr_view 对灯箱打开（点击/键盘）与 IntersectionObserver（>=50% >=1s）同 visitId+src 去重', async () => {
    vi.useFakeTimers();
    const beaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true });

    let observerCallback: IntersectionObserverCallback | null = null;
    class FakeIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;

    const cleanup = initJourneyProbe();
    trackJourneyNav('/posts/contact');

    function QrHarness() {
      const ref = useRef<HTMLDivElement>(null);
      return createElement(
        'div',
        null,
        createElement(
          'div',
          { ref },
          createElement('img', {
            src: '/uploads/qr/wechat.webp',
            alt: '微信二维码',
            tabIndex: 0,
            'data-lightbox-src': '/uploads/qr/wechat.webp',
          }),
        ),
        createElement(ArticleMediaEnhancer, {
          containerRef: ref,
          html: "<img src='/uploads/qr/wechat.webp' />",
        }),
      );
    }

    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });

    const { container } = render(createElement(QrHarness));
    const img = container.querySelector('img')!;

    // 1. IntersectionObserver 停留 >= 1000ms 触发一次 qr_view
    observerCallback!(
      [{ target: img, isIntersecting: true, intersectionRatio: 0.7 } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    await vi.advanceTimersByTimeAsync(1000);

    // 2. 键盘 Enter 打开灯箱同一 src，应被去重不重复记录
    fireEvent.keyDown(img, { key: 'Enter' });

    // 3. 另一张 QR 图通过显式/点击打开应记录一次
    trackJourneyQrView('/uploads/qr/group.png', 'article');
    trackJourneyQrView('/uploads/qr/group.png', 'article');

    flushJourneyQueue();
    vi.useRealTimers();
    const batches = await readBeacons(beaconSpy);
    const qrEvents = batches
      .flatMap((b) => b.events)
      .filter((e) => e.type === 'act' && e.props.action === 'qr_view');
    expect(qrEvents).toHaveLength(2);
    expect(qrEvents.map((e) => e.props.target)).toEqual(['/uploads/qr/wechat.webp', '/uploads/qr/group.png']);
    cleanup();
  });

  it('/tools 与 OmniBar 微漏斗透传 visitId + clientRequestId 并发出完整 act，且无任何预打标字段', async () => {
    const beaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true });

    let streamResolve!: (res: Awaited<ReturnType<typeof publicApi.intakeStream>>) => void;
    const intakeStreamSpy = vi.spyOn(publicApi, 'intakeStream').mockImplementation(
      ({ onDelta }) =>
        new Promise((resolve) => {
          onDelta('先做第一步');
          streamResolve = resolve;
        }),
    );

    const cleanup = initJourneyProbe();
    trackJourneyNav('/tools');
    const visitId = getJourneyVisitId()!;

    const user = userEvent.setup();
    const toolsView = render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/tools'] },
        createElement(ToolsPage),
      ),
    );

    const textarea = screen.getByLabelText('描述你的卡点');
    await user.click(screen.getByRole('button', { name: '想学 AI，从哪开始？' }));
    await user.click(textarea);
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(intakeStreamSpy).toHaveBeenCalledTimes(1);
    const callArg = intakeStreamSpy.mock.calls[0]![0];
    expect(callArg.visitId).toBe(visitId);
    expect(callArg.clientRequestId).toBeTruthy();

    streamResolve({
      clueId: 'clue-1',
      nextStep: '先做第一步。',
      bucketId: 'learn-ai',
      aiUsedFlag: true,
      poolStatus: 'candidate',
      citations: [{ slug: 'design-principles', title: '设计原则' }],
    });

    await waitFor(() => expect(screen.getByRole('link', { name: '设计原则' })).toBeInTheDocument());
    await user.click(screen.getByRole('link', { name: '设计原则' }));
    await user.click(screen.getByRole('button', { name: '重新开始' }));
    toolsView.unmount();

    // OmniBar search_open
    const omniView = render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/'] },
        createElement(OmniBarModal, { open: true, onClose: vi.fn() }),
      ),
    );
    omniView.unmount();

    flushJourneyQueue();
    vi.useRealTimers();
    const batches = await readBeacons(beaconSpy);
    const events = batches.flatMap((b) => b.events);
    const actions = events.filter((e) => e.type === 'act').map((e) => e.props.action);

    expect(actions).toEqual(
      expect.arrayContaining([
        'ask_starter_pick',
        'ask_focus',
        'ask_send',
        'ask_first_chunk',
        'citation_click',
        'ask_reset',
        'search_open',
      ]),
    );

    const serialized = JSON.stringify(batches);
    for (const forbidden of ['dropoff', 'good_exit', 'friction_exit', 'casual_exit', 'knowledge_blindspot']) {
      expect(serialized).not.toContain(forbidden);
    }
    cleanup();
  });

  it('委托捕获 internal_link/outbound_link，且 /tools 与 useAssistant 中断发出带 clientRequestId 的 ask_stop', async () => {
    const beaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true, writable: true });

    const cleanup = initJourneyProbe();
    trackJourneyNav('/me');

    const internalAnchor = document.createElement('a');
    internalAnchor.setAttribute('href', '/posts/design-principles');
    const outboundAnchor = document.createElement('a');
    outboundAnchor.setAttribute('href', 'https://github.com/AdgaiWalker');
    document.body.append(internalAnchor, outboundAnchor);
    internalAnchor.click();
    outboundAnchor.click();
    internalAnchor.remove();
    outboundAnchor.remove();

    // /tools stop
    let capturedClientReqId: string | null | undefined;
    vi.spyOn(publicApi, 'intakeStream').mockImplementation(({ clientRequestId, signal }) => {
      capturedClientReqId = clientRequestId;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });

    const user = userEvent.setup();
    const toolsView = render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/tools'] },
        createElement(ToolsPage),
      ),
    );
    await user.type(screen.getByLabelText('描述你的卡点'), '这个问题卡住了很久');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await user.click(await screen.findByRole('button', { name: '停止' }));
    toolsView.unmount();

    // article useAssistant ask_send + ask_first_chunk + ask_stop
    vi.spyOn(publicApi, 'assistantStream').mockImplementation(async ({ onText, signal, onAccepted }) => {
      onAccepted?.({
        version: 2,
        type: 'accepted',
        eventId: 'msg-1:0',
        requestId: 'req-1',
        messageId: 'msg-1',
        attemptId: 'att-1',
        runId: null,
        sequence: 0,
      });
      onText('已开始');
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('stream-aborted')), { once: true });
      });
    });
    vi.spyOn(publicApi, 'stopAssistant').mockResolvedValue({ state: 'CANCELLED', confirmed: true });

    const { result, unmount } = renderHook(() =>
      useAssistant({ placementKey: 'post-detail', scopeSlug: 'design-principles' }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.send('请展开说明第二步');
    });
    await waitFor(() => expect(result.current.activeMessageId).toBe('msg-1'));
    await act(async () => {
      await result.current.stop();
      await pending;
    });
    unmount();

    flushJourneyQueue();
    const batches = await readBeacons(beaconSpy);
    const acts = batches.flatMap((b) => b.events).filter((e) => e.type === 'act');

    expect(acts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ props: expect.objectContaining({ action: 'internal_link', target: '/posts/design-principles' }) }),
        expect.objectContaining({ props: expect.objectContaining({ action: 'outbound_link', target: 'https://github.com/AdgaiWalker' }) }),
        expect.objectContaining({ props: expect.objectContaining({ action: 'ask_stop', surface: 'tools', clientRequestId: capturedClientReqId }) }),
        expect.objectContaining({ props: expect.objectContaining({ action: 'ask_send', surface: 'article', slug: 'design-principles' }) }),
        expect.objectContaining({ props: expect.objectContaining({ action: 'ask_first_chunk', surface: 'article', slug: 'design-principles' }) }),
        expect.objectContaining({ props: expect.objectContaining({ action: 'ask_stop', surface: 'article', slug: 'design-principles' }) }),
      ]),
    );
    cleanup();
  });
});
