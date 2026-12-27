/**
 * 懒加载旧 chunk 404 时按构建版本安全重载一次，防止 sessionStorage 异常或死循环。
 */

export type PreloadRecoveryOptions = {
  sessionKey: string;
  getVersion: () => string;
};

export function installPreloadRecovery({
  sessionKey,
  getVersion,
}: PreloadRecoveryOptions): () => void {
  if (typeof window === 'undefined') return () => {};
  const onPreloadError = (event: Event) => {
    try {
      const version = getVersion();
      if (window.sessionStorage.getItem(sessionKey) === version) return;
      window.sessionStorage.setItem(sessionKey, version);
      event.preventDefault();
      window.location.reload();
    } catch {
      /* sessionStorage unavailable */
    }
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => window.removeEventListener('vite:preloadError', onPreloadError);
}
