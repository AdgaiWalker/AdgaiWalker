export class ApiError extends Error {
  constructor(public code: string, message: string, public statusCode = 0, public requestId?: string) {
    super(message);
    this.name = "ApiError";
  }
}

let token: string | undefined;
let username: string | undefined;
let sessionVersion = 0;
const requests = new Set<AbortController>();
const authListeners = new Set<() => void>();

export function onUnauthorized(listener: () => void) {
  authListeners.add(listener);
  return () => { authListeners.delete(listener); };
}
export function getAdminUsername(): string { return username ?? "Dora"; }
export function setAdminToken(value?: string, user?: string) {
  token = value?.trim() || undefined;
  username = user?.trim() || undefined;
  sessionVersion++;
  for (const r of requests) r.abort();
  requests.clear();
}

export const REQUEST_TIMEOUTS = { read: 10_000, write: 30_000, sync: 60_000, longTask: 180_000 } as const;

function assertValidPath(path: string) {
  if (!path.startsWith("/") || path.startsWith("//")) throw new ApiError("invalid-path", "接口地址不正确");
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...extra, ...(token ? { "x-admin-token": token } : {}), ...(username ? { "x-admin-username": username } : {}) };
}

export function notifyUnauthorized(): void {
  authListeners.forEach((fn) => fn());
}

export async function requestJson<T>(
  path: string,
  options: { signal?: AbortSignal; timeoutMs?: number; method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; backgroundPoll?: boolean } = {},
): Promise<T> {
  assertValidPath(path);
  const controller = new AbortController(), version = sessionVersion;
  requests.add(controller);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, options.timeoutMs ?? REQUEST_TIMEOUTS.read);
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  try {
    const res = await fetch(`/api${path}`, {
      method: options.method ?? "GET",
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      credentials: "same-origin",
      headers: authHeaders({
        Accept: "application/json",
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(options.backgroundPoll ? { "x-admin-background-poll": "1" } : {}),
      }),
      signal: controller.signal,
    });
    const requestId = res.headers.get("x-request-id") ?? undefined;
    if (version !== sessionVersion || controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
    if (res.status === 401) {
      authListeners.forEach((fn) => fn());
      throw new ApiError("admin-auth-required", "请验证管理权限后继续", 401, requestId);
    }
    if (!res.headers.get("content-type")?.includes("application/json"))
      throw new ApiError("invalid-response", "服务未返回数据，请检查 API 连接", res.status, requestId);
    let data: unknown;
    try { data = await res.json(); } catch { throw new ApiError("invalid-response", "服务返回的数据无法解析", res.status, requestId); }
    if (!res.ok) {
      const body = data as { code?: string; message?: string } | null;
      throw new ApiError(body?.code ?? "request-failed", body?.message ?? "请求失败，请稍后重试", res.status, requestId);
    }
    if (version !== sessionVersion || controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
    return data as T;
  } catch (error) {
    if (timedOut) throw new ApiError("request-timeout", "等待超时：服务可能仍在后台执行，请稍后刷新查看结果，不要重复提交");
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
    throw new ApiError("network-unavailable", "无法连接本站服务，请检查网络与 API");
  } finally {
    clearTimeout(timer);
    requests.delete(controller);
    options.signal?.removeEventListener("abort", abort);
  }
}

/** 轻量观测埋点上报（fail-open + keepalive，绝不触发登出或打断主交互）。 */
export function postTelemetry(path: string, body: unknown): void {
  if (typeof fetch !== "function" || (import.meta as { env?: { VITEST?: unknown } }).env?.VITEST) return;
  try {
    void fetch(`/api${path}`, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: authHeaders({ "Content-Type": "application/json", "x-admin-background-poll": "1" }),
      body: JSON.stringify(body),
    }).catch(() => undefined);
  } catch {
    // fail-open
  }
}
