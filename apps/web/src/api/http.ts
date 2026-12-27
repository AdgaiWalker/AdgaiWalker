/**
 * 公开站 HTTP 门面传输
 * 职责：fetch + JSON 解析，/api 前缀 + 抛 ApiError。
 */
import { ApiError, parseJsonResponse, readApiErrorPayload } from '@walker/browser/http';

export { ApiError };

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

  const parsed = await parseJsonResponse(res);
  const data = parsed.ok ? parsed.data : null;

  if (!res.ok) {
    const body = readApiErrorPayload(data);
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
