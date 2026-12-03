/**
 * 公开站 HTTP 门面传输
 * 职责：fetch + JSON 解析，/api 前缀 + 抛 ApiError。
 */

export type JsonRequestOk<T> = { ok: true; data: T };
export type JsonRequestFail = {
  ok: false;
  status: number;
  code: string;
  message?: string;
};
export type JsonRequestResult<T> = JsonRequestOk<T> | JsonRequestFail;

export async function fetchJson<T>(
  url: string,
  init?: RequestInit,
): Promise<JsonRequestResult<T>> {
  let res: Response;
  try {
    const headers = new Headers(init?.headers);
    const isFormData =
      typeof FormData !== 'undefined' && init?.body instanceof FormData;
    if (!isFormData && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    res = await fetch(url, {
      credentials: 'include',
      ...init,
      headers,
    });
  } catch (err: unknown) {
    if (init?.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return {
        ok: false,
        status: 0,
        code: 'client-abort',
        message: '已停止回答',
      };
    }
    /* 断网 / 代理挂 / 无 API 主机 */
    return {
      ok: false,
      status: 0,
      code: 'network-error',
      message: '无法连接服务',
    };
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const body = data as { code?: string; message?: string } | null;
    const fallbackCode =
      res.status === 404
        ? 'api-not-found'
        : res.status === 502 || res.status === 503 || res.status === 504
          ? 'api-unavailable'
          : res.statusText || 'request-failed';
    return {
      ok: false,
      status: res.status,
      code: body?.code ?? fallbackCode,
      message: body?.message,
    };
  }

  return { ok: true, data: data as T };
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
}

export async function publicRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const result = await fetchJson<T>(`/api${path}`, init);
  if (!result.ok) {
    throw new ApiError(result.code, result.message);
  }
  return result.data;
}
