/**
 * 基于成熟零依赖 WebCodecs 媒体库 `mediabunny` 的按需浏览器转码：
 * - 仅在拖入 QuickTime `.mov` 或非 `faststart` MP4 时动态懒加载（平时 0 KB）；
 * - 优先流拷贝（H.264 秒转），若为 Apple HEVC 自动调用 GPU 硬件编码为通用 H.264 (AVC) + AAC；
 * - 开启 `fastStart: 'in-memory'` 将 `moov` 索引移至文件头，确保全平台秒播秒拖；
 * - 任何环境不支持时 fail-open 退回原文件上传，绝不阻塞写作。
 */

export interface VideoConvertResult {
  file: File;
  converted: boolean;
  fallbackReason?: string;
}

export async function convertVideoToUniversalMp4(
  file: File,
  options: {
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<VideoConvertResult> {
  if (options.signal?.aborted) {
    throw new DOMException("已取消转码", "AbortError");
  }
  if (typeof VideoDecoder !== "function" || typeof VideoEncoder !== "function") {
    return { file, converted: false, fallbackReason: "当前浏览器不支持硬件转码，已按原格式上传" };
  }

  let input: { dispose?: () => void } | null = null;
  try {
    const mb = await import("mediabunny");
    if (options.signal?.aborted) {
      throw new DOMException("已取消转码", "AbortError");
    }

    const mbInput = new mb.Input({
      formats: mb.ALL_FORMATS,
      source: new mb.BlobSource(file),
    });
    input = mbInput;

    const target = new mb.BufferTarget();
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }),
      target,
    });

    const conversion = await mb.Conversion.init({
      input: mbInput,
      output,
      tracks: "primary",
      video: { codec: "avc" },
      audio: { codec: "aac" },
      showWarnings: false,
    });

    if (!conversion.isValid) {
      return { file, converted: false, fallbackReason: "视频编码暂不支持自动转通用 MP4，已按原格式上传" };
    }

    const onAbort = () => {
      void conversion.cancel();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    conversion.onProgress = (progress) => {
      options.onProgress?.(Math.min(99, Math.max(0, Math.round(progress * 100))));
    };

    try {
      await conversion.execute();
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }

    if (options.signal?.aborted) {
      throw new DOMException("已取消转码", "AbortError");
    }
    if (!target.buffer || target.buffer.byteLength === 0) {
      return { file, converted: false, fallbackReason: "自动转码输出为空，已按原格式上传" };
    }

    options.onProgress?.(100);
    const outName = `${file.name.replace(/\.[^.]+$/, "") || "video"}.mp4`;
    const mp4File = new File([target.buffer], outName, { type: "video/mp4" });
    return { file: mp4File, converted: true };
  } catch (err) {
    if (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "ConversionCanceledError") ||
      options.signal?.aborted
    ) {
      throw new DOMException("已取消转码", "AbortError");
    }
    return { file, converted: false, fallbackReason: "自动转码未完成，已按原格式上传" };
  } finally {
    try {
      input?.dispose?.();
    } catch {
      // 忽略清理异常
    }
  }
}
