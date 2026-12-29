/**
 * TurnstileWidget — 按需加载 Cloudflare Turnstile 无感验证组件（仅在后端返回 siteKey 时挂载）。
 * - 失败绝不永久缓存 scriptPromise，重试时可重新拉取 api.js。
 * - Token 单次有效：每次真实提交结束后通过递增 resetNonce 调用 window.turnstile.reset(widgetId)；
 *   若此前脚本/挂载失败，resetNonce 也会触发重新挂载。
 */
import { useEffect, useRef, useState } from 'react';

export type TurnstileWidgetStatus = 'loading' | 'ready' | 'expired' | 'error';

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
let scriptPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
    const finish = (api: TurnstileApi | null) => {
      if (!api) scriptPromise = null;
      resolve(api);
    };
    if (existing) {
      existing.addEventListener('load', () => finish(window.turnstile ?? null), { once: true });
      existing.addEventListener('error', () => {
        existing.remove();
        finish(null);
      }, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => finish(window.turnstile ?? null);
    script.onerror = () => {
      script.remove();
      finish(null);
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

export interface TurnstileWidgetProps {
  siteKey: string;
  action?: string;
  resetNonce: number;
  onToken: (token: string | null) => void;
  onStatusChange?: (status: TurnstileWidgetStatus) => void;
}

export function TurnstileWidget({
  siteKey,
  action = 'intake',
  resetNonce,
  onToken,
  onStatusChange,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onStatusRef = useRef(onStatusChange);
  onStatusRef.current = onStatusChange;
  const [mountNonce, setMountNonce] = useState(0);

  useEffect(() => {
    let active = true;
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
          appearance: 'interaction-only',
          theme: 'auto',
          retry: 'auto',
          'refresh-expired': 'auto',
          callback: (token) => {
            onStatusRef.current?.('ready');
            onTokenRef.current(token);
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
  }, [siteKey, action, mountNonce]);

  useEffect(() => {
    if (resetNonce === 0) return;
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
