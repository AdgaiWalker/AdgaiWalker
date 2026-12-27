/**
 * 管理端富媒体网络门面（唯一 fetch/XHR 出口，隔离 pages 与底层传输）：
 * 1) uploadLocalMedia：零配置本地图片直传至 /api/admin/media/upload（原始二进制）；
 * 2) requestMediaPresign + putPresignedMedia：浏览器直传 R2/S3（带真实进度与 AbortController 取消）；
 * 3) resolveMediaPreviewUrl：Milkdown 编辑器预览代理（鉴权加载本地图片 Blob，视频自动以封面帧展示）。
 */
import {
  isVideoUrl,
  LOCAL_MEDIA_FILENAME_RE,
  LOCAL_MEDIA_URL_PREFIX,
  parseMediaUrl,
  type MediaPresignRequest,
  type MediaPresignResponse,
  type MediaUploadResult,
} from "@walker/shared/media";
import { ADMIN_API_ROUTES } from "@walker/shared/ops";
import { ApiError, authHeaders, notifyUnauthorized, requestJson, REQUEST_TIMEOUTS } from "./http";

const MAX_PREVIEW_CACHE = 128;
const localPreviewCache = new Map<string, string>();
const VIDEO_PLACEHOLDER_SVG =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">' +
      '<rect width="640" height="360" fill="#18181b"/>' +
      '<circle cx="320" cy="180" r="34" fill="none" stroke="#f4f4f5" stroke-width="2.5"/>' +
      '<polygon points="310,164 340,180 310,196" fill="#f4f4f5"/>' +
      "</svg>",
  );

export async function uploadLocalMedia(
  blob: Blob,
  options: { signal?: AbortSignal } = {},
): Promise<MediaUploadResult> {
  const res = await fetch(`/api${ADMIN_API_ROUTES.mediaUploadLocal}`, {
    method: "POST",
    credentials: "same-origin",
    headers: authHeaders({
      Accept: "application/json",
      "Content-Type": blob.type || "application/octet-stream",
    }),
    body: blob,
    signal: options.signal,
  });
  const requestId = res.headers.get("x-request-id") ?? undefined;
  if (res.status === 401) {
    notifyUnauthorized();
    throw new ApiError("admin-auth-required", "请验证管理权限后继续", 401, requestId);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    throw new ApiError("invalid-response", "上传响应无法解析，请稍后重试", res.status, requestId);
  }
  if (!res.ok) {
    const body = data as { code?: string; message?: string } | null;
    throw new ApiError(body?.code ?? "media-upload-failed", body?.message ?? "图片上传失败", res.status, requestId);
  }
  return data as MediaUploadResult;
}

export function requestMediaPresign(
  req: MediaPresignRequest,
  options: { signal?: AbortSignal } = {},
): Promise<MediaPresignResponse> {
  return requestJson<MediaPresignResponse>(ADMIN_API_ROUTES.mediaPresign, {
    method: "POST",
    body: req,
    timeoutMs: REQUEST_TIMEOUTS.write,
    signal: options.signal,
  });
}

/** 浏览器直传 R2/S3（不经 API 服务器转发二进制），支持实时上传百分比与取消。 */
export function putPresignedMedia(
  presign: MediaPresignResponse,
  blob: Blob,
  options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
  if (typeof XMLHttpRequest === "undefined") {
    return fetch(presign.uploadUrl, {
      method: presign.method,
      headers: presign.headers,
      body: blob,
      signal: options.signal,
    }).then((res) => {
      if (!res.ok) throw new ApiError("media-put-failed", `对象存储直传失败（HTTP ${res.status}）`, res.status);
      options.onProgress?.(100);
    });
  }

  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    if (options.signal?.aborted) {
      reject(new DOMException("上传已取消", "AbortError"));
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    xhr.open(presign.method, presign.uploadUrl, true);
    for (const [k, v] of Object.entries(presign.headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        options.onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        options.onProgress?.(100);
        resolve();
      } else {
        reject(
          new ApiError(
            "media-put-failed",
            `对象存储直传失败（HTTP ${xhr.status}），请检查 R2 存储桶 CORS 规则是否允许当前后台域名 PUT`,
            xhr.status,
          ),
        );
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(
        new ApiError(
          "media-put-network",
          "对象存储直传受阻：请检查网络或 R2 存储桶 CORS 配置是否允许 PUT 与 Content-Type 头",
        ),
      );
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("上传已取消", "AbortError"));
    };

    xhr.send(blob);
  });
}

/** 供 Milkdown 编辑器画布渲染预览：本地图片走鉴权 Blob 缓存，视频展示其封面帧。 */
export async function resolveMediaPreviewUrl(rawUrl: string): Promise<string> {
  const parsed = parseMediaUrl(rawUrl);
  if (parsed.kind === "video") {
    if (parsed.poster && !isVideoUrl(parsed.poster)) {
      return resolveMediaPreviewUrl(parsed.poster);
    }
    return VIDEO_PLACEHOLDER_SVG;
  }

  const clean = parsed.cleanUrl;
  if (clean.startsWith(LOCAL_MEDIA_URL_PREFIX)) {
    const filename = clean.slice(LOCAL_MEDIA_URL_PREFIX.length).toLowerCase();
    if (!LOCAL_MEDIA_FILENAME_RE.test(filename)) return clean;
    const cached = localPreviewCache.get(filename);
    if (cached) return cached;
    try {
      const res = await fetch(`/api${ADMIN_API_ROUTES.mediaLocalFile(filename)}`, {
        method: "GET",
        credentials: "same-origin",
        headers: authHeaders({ "x-admin-background-poll": "1" }),
      });
      if (!res.ok) return clean;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      if (localPreviewCache.size >= MAX_PREVIEW_CACHE) {
        const oldestKey = localPreviewCache.keys().next().value;
        if (oldestKey !== undefined) {
          const oldUrl = localPreviewCache.get(oldestKey);
          localPreviewCache.delete(oldestKey);
          if (oldUrl) URL.revokeObjectURL(oldUrl);
        }
      }
      localPreviewCache.set(filename, objUrl);
      return objUrl;
    } catch {
      return clean;
    }
  }
  return clean;
}
