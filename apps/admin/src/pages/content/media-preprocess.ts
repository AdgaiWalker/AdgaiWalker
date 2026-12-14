/**
 * 浏览器端零依赖富媒体预处理与上传编排：
 * - 图片：Canvas 重编码 WebP（自动纠正方向、剥离 EXIF/GPS、长边限制 2400px、提取精确宽高；动图 GIF 保留原帧）
 * - 视频：魔数校验 + ISO-BMFF faststart / QuickTime .mov 提示 + 提取精确宽高/时长 + 首帧 WebP 封面
 * - 自动路由：图片按存储模式走本地上传或 R2 直传；视频直传 R2（未配 R2 时提前给出可读引导）
 */
import {
  formatMediaUrl,
  inspectMp4Faststart,
  MEDIA_MAX_LOCAL_IMAGE_BYTES,
  MEDIA_MAX_REMOTE_IMAGE_BYTES,
  MEDIA_MAX_REMOTE_VIDEO_BYTES,
  sniffMediaMagicBytes,
  type MediaStorageMode,
} from "@walker/shared";
import { ApiError } from "../../api/http";
import { putPresignedMedia, requestMediaPresign, uploadLocalMedia } from "../../api/media";
import { convertVideoToUniversalMp4 } from "./media-video-convert";

const MAX_IMAGE_EDGE = 2400;
const MAX_POSTER_EDGE = 1280;
const WEBP_QUALITY = 0.84;
const POSTER_QUALITY = 0.82;
const VIDEO_HEADER_PROBE_BYTES = 2 * 1024 * 1024;
/** 同会话内对同一本地文件的秒传缓存，避免重复拖入时再次转码与上传。 */
const sessionUploadCache = new Map<string, UploadedArticleMedia>();

function fileSessionKey(file: File, storageMode: MediaStorageMode): string {
  return `${storageMode}:${file.name}:${file.size}:${file.lastModified}`;
}

export interface PreprocessedImage {
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  sha256: string;
}

export interface PreprocessedVideo {
  blob: Blob;
  mime: string;
  width?: number;
  height?: number;
  duration?: number;
  posterBlob: Blob | null;
  sha256: string;
  warnings: string[];
}

export interface UploadedArticleMedia {
  url: string;
  markdown: string;
  kind: "image" | "video";
  warnings: string[];
}

function bytesToHex(buffer: ArrayBuffer): string {
  const arr = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < arr.length; i += 1) {
    out += arr[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Blob(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(digest);
}

function cleanCaptionFromFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").trim();
  if (!base || /^(?:image|img|screenshot|pasted|clip|untitled|vid|video)[-_ ]?\d*$/i.test(base)) {
    return "";
  }
  return base.replace(/[\[\]()\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function isVideoFile(file: File): boolean {
  if (file.type.startsWith("video/")) return true;
  return /\.(?:mp4|webm|mov|m4v)$/i.test(file.name);
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), mime, quality);
  });
}

function loadImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ApiError("media-decode-failed", "无法读取图片尺寸，请检查文件是否损坏"));
    };
    img.src = url;
  });
}

/** 浏览器端图片预处理：去 EXIF/GPS、限长边、压 WebP 并提取精确宽高（GIF 保留动图原字节）。 */
export async function preprocessImageFile(file: File): Promise<PreprocessedImage> {
  const headerBytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const sniffed = sniffMediaMagicBytes(headerBytes);
  if (!sniffed || sniffed.kind !== "image") {
    throw new ApiError("media-type-unsupported", "仅支持 PNG、JPEG、WebP、GIF、AVIF 图片（已拦截不安全或未知格式）");
  }

  // GIF 动图直接保留原字节，避免 Canvas 重绘丢帧
  if (sniffed.mime === "image/gif") {
    const dims = await loadImageDimensions(file);
    const sha256 = await sha256Blob(file);
    return { blob: file, mime: "image/gif", width: dims.width, height: dims.height, sha256 };
  }

  let srcWidth = 0;
  let srcHeight = 0;
  let drawSource: CanvasImageSource | null = null;
  let closeBitmap: (() => void) | null = null;

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    srcWidth = bitmap.width;
    srcHeight = bitmap.height;
    drawSource = bitmap;
    closeBitmap = () => bitmap.close();
  } else {
    const url = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new ApiError("media-decode-failed", "图片解码失败"));
      el.src = url;
    }).finally(() => URL.revokeObjectURL(url));
    srcWidth = img.naturalWidth;
    srcHeight = img.naturalHeight;
    drawSource = img;
  }

  try {
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(srcWidth, srcHeight, 1));
    const width = Math.max(16, Math.round(srcWidth * scale));
    const height = Math.max(16, Math.round(srcHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ApiError("media-canvas-unavailable", "浏览器画布不可用");
    ctx.drawImage(drawSource, 0, 0, width, height);

    let encoded = await canvasToBlob(canvas, "image/webp", WEBP_QUALITY);
    if (!encoded || encoded.type !== "image/webp") {
      encoded = await canvasToBlob(canvas, "image/jpeg", 0.88);
    }
    if (!encoded) {
      throw new ApiError("media-encode-failed", "图片压缩编码失败");
    }

    const sha256 = await sha256Blob(encoded);
    return {
      blob: encoded,
      mime: encoded.type || "image/webp",
      width,
      height,
      sha256,
    };
  } finally {
    closeBitmap?.();
  }
}

function probeVideoAndCapturePoster(file: File): Promise<{
  width?: number;
  height?: number;
  duration?: number;
  posterBlob: Blob | null;
}> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let settled = false;

    const finish = (result: { width?: number; height?: number; duration?: number; posterBlob: Blob | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const timer = setTimeout(() => finish({ posterBlob: null }), 8000);

    const captureFrame = async () => {
      const width = video.videoWidth || undefined;
      const height = video.videoHeight || undefined;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : undefined;
      let posterBlob: Blob | null = null;
      if (width && height) {
        try {
          const scale = Math.min(1, MAX_POSTER_EDGE / Math.max(width, height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(16, Math.round(width * scale));
          canvas.height = Math.max(16, Math.round(height * scale));
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            posterBlob = await canvasToBlob(canvas, "image/webp", POSTER_QUALITY);
          }
        } catch {
          posterBlob = null;
        }
      }
      finish({ width, height, duration, posterBlob });
    };

    video.onloadedmetadata = () => {
      const seekTarget = Number.isFinite(video.duration) && video.duration > 0.4 ? Math.min(0.25, video.duration / 4) : 0;
      if (seekTarget > 0) {
        video.onseeked = () => void captureFrame();
        video.currentTime = seekTarget;
      } else {
        video.onloadeddata = () => void captureFrame();
      }
    };

    video.onerror = () => finish({ posterBlob: null });
    video.src = url;
  });
}

/** 上传一张已压缩好的 WebP/JPEG 封面帧（视频首帧或作者手动「设为封面」共用）。 */
export async function uploadPosterBlob(
  posterBlob: Blob,
  options: { storageMode: MediaStorageMode; signal?: AbortSignal },
): Promise<string> {
  const mime = posterBlob.type || "image/webp";
  if (options.storageMode === "s3") {
    const posterSha = await sha256Blob(posterBlob);
    const posterPresign = await requestMediaPresign(
      {
        kind: "poster",
        sha256: posterSha,
        mime,
        bytes: posterBlob.size,
      },
      { signal: options.signal },
    );
    if (!posterPresign.alreadyExists) {
      await putPresignedMedia(posterPresign, posterBlob, { signal: options.signal });
    }
    return posterPresign.publicUrl;
  }
  const uploaded = await uploadLocalMedia(posterBlob, { signal: options.signal });
  return uploaded.url;
}

/** 浏览器端视频预处理：魔数校验 + 自动转通用 H.264 faststart MP4 + 提取宽高/时长/首帧封面。 */
export async function preprocessVideoFile(
  file: File,
  options: {
    onStage?: (stage: string, percent?: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<PreprocessedVideo> {
  if (file.size > MEDIA_MAX_REMOTE_VIDEO_BYTES) {
    throw new ApiError(
      "media-too-large",
      `视频大小超过上限（最大 ${Math.round(MEDIA_MAX_REMOTE_VIDEO_BYTES / (1024 * 1024))} MB）`,
    );
  }
  const probeBytes = new Uint8Array(await file.slice(0, Math.min(file.size, VIDEO_HEADER_PROBE_BYTES)).arrayBuffer());
  const sniffed = sniffMediaMagicBytes(probeBytes);
  if (!sniffed || sniffed.kind !== "video") {
    throw new ApiError("media-type-unsupported", "仅支持 MP4、WebM 或 QuickTime (.mov) 视频文件");
  }

  let workingFile = file;
  let workingMime = sniffed.mime;
  const warnings: string[] = [];
  const faststartReport = inspectMp4Faststart(probeBytes);
  const needsUniversalMp4 = faststartReport.isQuickTime || (faststartReport.isIsoBmff && !faststartReport.faststart);

  if (needsUniversalMp4) {
    options.onStage?.("正在转为全平台通用 MP4（faststart）…", 0);
    const conv = await convertVideoToUniversalMp4(file, {
      signal: options.signal,
      onProgress: (pct) => options.onStage?.(`正在转为全平台通用 MP4… ${pct}%`, pct),
    });
    if (conv.converted) {
      workingFile = conv.file;
      workingMime = "video/mp4";
    } else if (faststartReport.isQuickTime) {
      warnings.push("检测到 QuickTime .mov 且自动转码未生效：部分浏览器兼容性弱于 MP4 (H.264)");
    } else {
      warnings.push("视频索引位于尾部，拖动进度条可能稍慢");
    }
  }

  options.onStage?.("正在提取视频信息与首帧封面…");
  const [meta, sha256] = await Promise.all([probeVideoAndCapturePoster(workingFile), sha256Blob(workingFile)]);
  return {
    blob: workingFile,
    mime: workingMime,
    width: meta.width,
    height: meta.height,
    duration: meta.duration,
    posterBlob: meta.posterBlob,
    sha256,
    warnings,
  };
}

/** 统一单文件上传管线：返回带标准 `#w=&h=&d=&poster=` 的可降级 Markdown 片段。 */
export async function uploadArticleMediaFile(
  file: File,
  options: {
    storageMode: MediaStorageMode;
    onStage?: (stage: string, percent?: number) => void;
    signal?: AbortSignal;
  },
): Promise<UploadedArticleMedia> {
  const cacheKey = fileSessionKey(file, options.storageMode);
  const cached = sessionUploadCache.get(cacheKey);
  if (cached) {
    options.onStage?.("已秒传复用（无需重复转码与上传）", 100);
    return cached;
  }

  const caption = cleanCaptionFromFilename(file.name);

  if (isVideoFile(file)) {
    if (options.storageMode !== "s3") {
      throw new ApiError(
        "media-video-requires-s3",
        "上传本地视频需要先配置免费对象存储（Cloudflare R2），请前往「系统设置 → 媒体存储」开启",
        409,
      );
    }

    options.onStage?.("正在检查视频格式…");
    const prepared = await preprocessVideoFile(file, {
      onStage: options.onStage,
      signal: options.signal,
    });
    if (options.signal?.aborted) throw new DOMException("上传已取消", "AbortError");

    let posterUrl: string | undefined;
    if (prepared.posterBlob) {
      options.onStage?.("正在上传视频封面帧…", 5);
      posterUrl = await uploadPosterBlob(prepared.posterBlob, {
        storageMode: options.storageMode,
        signal: options.signal,
      });
    }

    options.onStage?.("正在检查对象存储秒传并直传视频…", 10);
    const videoPresign = await requestMediaPresign(
      {
        kind: "video",
        sha256: prepared.sha256,
        mime: prepared.mime,
        bytes: prepared.blob.size,
      },
      { signal: options.signal },
    );
    if (videoPresign.alreadyExists) {
      options.onStage?.("视频已在对象存储存在，已秒传复用", 100);
    } else {
      await putPresignedMedia(videoPresign, prepared.blob, {
        signal: options.signal,
        onProgress: (pct) => options.onStage?.(`正在直传视频… ${pct}%`, pct),
      });
    }

    const url = formatMediaUrl(videoPresign.publicUrl, {
      width: prepared.width,
      height: prepared.height,
      duration: prepared.duration,
      poster: posterUrl,
    });
    const result: UploadedArticleMedia = {
      url,
      markdown: `![${caption}](${url})`,
      kind: "video",
      warnings: prepared.warnings,
    };
    sessionUploadCache.set(cacheKey, result);
    return result;
  }

  // 图片分支
  options.onStage?.("正在压缩图片并去除位置隐私…");
  const prepared = await preprocessImageFile(file);
  if (options.signal?.aborted) throw new DOMException("上传已取消", "AbortError");

  if (options.storageMode === "s3") {
    if (prepared.blob.size > MEDIA_MAX_REMOTE_IMAGE_BYTES) {
      throw new ApiError("media-too-large", "压缩后图片仍超过 15 MB 上限");
    }
    options.onStage?.("正在直传图片到对象存储…");
    const presign = await requestMediaPresign(
      {
        kind: "image",
        sha256: prepared.sha256,
        mime: prepared.mime,
        bytes: prepared.blob.size,
      },
      { signal: options.signal },
    );
    if (!presign.alreadyExists) {
      await putPresignedMedia(presign, prepared.blob, {
        signal: options.signal,
        onProgress: (pct) => options.onStage?.(`正在上传图片… ${pct}%`, pct),
      });
    }
    const url = formatMediaUrl(presign.publicUrl, { width: prepared.width, height: prepared.height });
    const result: UploadedArticleMedia = { url, markdown: `![${caption}](${url})`, kind: "image", warnings: [] };
    sessionUploadCache.set(cacheKey, result);
    return result;
  }

  if (prepared.blob.size > MEDIA_MAX_LOCAL_IMAGE_BYTES) {
    throw new ApiError("media-too-large", "压缩后图片仍超过 8 MB 上限");
  }
  options.onStage?.("正在上传图片…");
  const uploaded = await uploadLocalMedia(prepared.blob, { signal: options.signal });
  const url = formatMediaUrl(uploaded.url, { width: prepared.width, height: prepared.height });
  const result: UploadedArticleMedia = { url, markdown: `![${caption}](${url})`, kind: "image", warnings: [] };
  sessionUploadCache.set(cacheKey, result);
  return result;
}
