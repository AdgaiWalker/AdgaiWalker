/**
 * TurnstileWidget — 按需加载 Cloudflare Turnstile 无感验证组件（仅在后端返回 siteKey 时挂载）。
 * - 支持路由意图预加载（preloadTurnstileApi），失败绝不永久缓存 scriptPromise。
 * - 默认 appearance='interaction-only'；当需要人工交互时响应 before-interactive-callback，
 *   并在超时/错误/后端 turnstile-failed 时切到 forceVisible（appearance='always'）确保验证框真正可见。
 * - Token 单次有效：每次真实提交结束后通过递增 resetNonce 调用 window.turnstile.reset(widgetId)；
 *   若此前脚本/挂载失败，resetNonce 也会触发重新挂载。
 */
import { useEffect, useRef, useState } from 'react';

export type TurnstileWidgetStatus = 'loading' | 'interactive' | 'ready' | 'expired' | 'error';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      appearance?: 'always' | 'execute' | 'interaction-only';
      theme?: 'auto' | 'light' | 'dark';
      retry?: 'auto' | 'never';
      'refresh-expired'?: 'auto' | 'manual' | 'never';
      callback: (token: string) => void;
      'before-interactive-callback'?: () => void;
      'after-interactive-callback'?: () => void;
      'timeout-callback'?: () => void;
      'unsupported-callback'?: () => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TURNSTILE_SCRIPT_TIMEOUT_MS = 12_000;
let scriptPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (api: TurnstileApi | null) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (!api) scriptPromise = null;
      resolve(api);
    };

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
    const targetScript = existing ?? (() => {
      const script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
      return script;
    })();

    timer = setTimeout(() => {
      targetScript.remove();
      finish(window.turnstile ?? null);
    }, TURNSTILE_SCRIPT_TIMEOUT_MS);

    targetScript.addEventListener('load', () => finish(window.turnstile ?? null), { once: true });
    targetScript.addEventListener('error', () => {
      targetScript.remove();
      finish(null);
    }, { once: true });
  });

  return scriptPromise;
}

/** 路由悬停或预取 /tools 时提前拉取 api.js，缩短首屏冷启动等待。 */
export function preloadTurnstileApi(): void {
  if ((import.meta as { env?: { VITEST?: unknown } }).env?.VITEST) return;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    void loadTurnstileApi();
  } catch {
    // 预加载失败不影响页面，真正挂载时仍会重试
  }
}

export interface TurnstileWidgetProps {
  siteKey: string;
  action?: string;
  resetNonce: number;
  forceVisible?: boolean;
  onToken: (token: string | null) => void;
  onStatusChange?: (status: TurnstileWidgetStatus) => void;
}

export function TurnstileWidget({
  siteKey,
  action = 'intake',
  resetNonce,
  forceVisible = false,
  onToken,
  onStatusChange,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onStatusRef = useRef(onStatusChange);
  onStatusRef.current = onStatusChange;
  const mountedResetNonceRef = useRef(resetNonce);
  const latestResetNonceRef = useRef(resetNonce);
  latestResetNonceRef.current = resetNonce;
  const [mountNonce, setMountNonce] = useState(0);

  useEffect(() => {
    let active = true;
    mountedResetNonceRef.current = latestResetNonceRef.current;
    onStatusRef.current?.('loading');
    void loadTurnstileApi().then((api) => {
      if (!active || !containerRef.current) return;
      if (!api) {
        onStatusRef.current?.('error');
        onTokenRef.current(null);
        return;
      }
      if (widgetIdRef.current) {
        try {
          api.remove(widgetIdRef.current);
        } catch {}
        widgetIdRef.current = null;
      }
      try {
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          action,
          appearance: forceVisible ? 'always' : 'interaction-only',
          theme: 'auto',
          retry: 'auto',
          'refresh-expired': 'auto',
          callback: (token) => {
            onStatusRef.current?.('ready');
            onTokenRef.current(token);
          },
          'before-interactive-callback': () => {
            onStatusRef.current?.('interactive');
            containerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          },
          'after-interactive-callback': () => {
            onStatusRef.current?.('loading');
          },
          'timeout-callback': () => {
            onStatusRef.current?.('expired');
            onTokenRef.current(null);
          },
          'unsupported-callback': () => {
            onStatusRef.current?.('error');
            onTokenRef.current(null);
          },
          'expired-callback': () => {
            onStatusRef.current?.('expired');
            onTokenRef.current(null);
          },
          'error-callback': () => {
            onStatusRef.current?.('error');
            onTokenRef.current(null);
          },
        });
        if (forceVisible) {
          containerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        }
      } catch {
        onStatusRef.current?.('error');
        onTokenRef.current(null);
      }
    });

    return () => {
      active = false;
      const widgetId = widgetIdRef.current;
      widgetIdRef.current = null;
      if (widgetId && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {}
      }
    };
  }, [siteKey, action, forceVisible, mountNonce]);

  useEffect(() => {
    if (resetNonce === 0 || mountedResetNonceRef.current === resetNonce) return;
    mountedResetNonceRef.current = resetNonce;
    onTokenRef.current(null);
    onStatusRef.current?.('loading');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {}
    }
    setMountNonce((n) => n + 1);
  }, [resetNonce]);

  return <div ref={containerRef} className="ask-turnstile" />;
}
