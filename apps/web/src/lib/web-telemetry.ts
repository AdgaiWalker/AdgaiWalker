/**
 * 公开站诊断报告与动态 chunk 404 自愈守卫（零外部请求、无内存事件环）。
 */
export const PRELOAD_RELOAD_SESSION_KEY = 'walker:web-preload-reloaded';

export function getWebBuildVersion(): string {
  return typeof __WEB_BUILD_VERSION__ !== 'undefined' ? __WEB_BUILD_VERSION__ : 'dev';
}

export function formatDiagnosticsReport(error?: { message?: string; stack?: string } | null): string {
  return JSON.stringify(
    {
      version: getWebBuildVersion(),
      route: typeof window !== 'undefined' ? window.location.pathname : '/',
      capturedAt: new Date().toISOString(),
      error: error ? { message: error.message ?? 'unknown', stack: error.stack?.slice(0, 400) } : null,
    },
    null,
    2,
  );
}

/** 安装动态 chunk 404 自愈监听（返回清理函数方便单测与严格模式卸载）。 */
export function installGlobalWebErrorHandlers(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onPreloadError = (event: Event) => {
    try {
      const current = getWebBuildVersion();
      if (window.sessionStorage.getItem(PRELOAD_RELOAD_SESSION_KEY) === current) return;
      window.sessionStorage.setItem(PRELOAD_RELOAD_SESSION_KEY, current);
      event.preventDefault();
      window.location.reload();
    } catch {
      /* sessionStorage unavailable */
    }
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => window.removeEventListener('vite:preloadError', onPreloadError);
}
