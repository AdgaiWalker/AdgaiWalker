export const ADMIN_PRELOAD_RELOAD_KEY = "walker:admin-preload-reloaded";

function currentAdminBuildVersion(): string {
  return typeof __ADMIN_BUILD_VERSION__ !== "undefined" ? __ADMIN_BUILD_VERSION__ : "dev";
}

/** 懒加载旧 chunk 404 时按构建版本安全重载一次，防止 sessionStorage 异常或死循环。 */
export function installAdminPreloadRecovery(): () => void {
  if (typeof window === "undefined") return () => {};
  const onPreloadError = (event: Event) => {
    try {
      const version = currentAdminBuildVersion();
      if (window.sessionStorage.getItem(ADMIN_PRELOAD_RELOAD_KEY) === version) return;
      window.sessionStorage.setItem(ADMIN_PRELOAD_RELOAD_KEY, version);
      event.preventDefault();
      window.location.reload();
    } catch {
      /* sessionStorage unavailable */
    }
  };
  window.addEventListener("vite:preloadError", onPreloadError);
  return () => window.removeEventListener("vite:preloadError", onPreloadError);
}
