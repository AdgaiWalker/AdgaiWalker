/**
 * 浏览器端共享 HTTP 错误与 JSON 响应解析原语。
 */

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string = code,
    public statusCode = 0,
    public requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function readApiErrorPayload(
  data: unknown,
): { code?: string; message?: string } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  return {
    code: typeof record.code === 'string' ? record.code : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
  };
}

export async function parseJsonResponse(
  res: Response,
  options: { requireJsonContentType?: boolean } = {},
): Promise<{ ok: true; data: unknown } | { ok: false; reason: 'non-json' | 'invalid-json' }> {
  if (
    options.requireJsonContentType &&
    !res.headers.get('content-type')?.includes('application/json')
  ) {
    return { ok: false, reason: 'non-json' };
  }
  try {
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
}
