/**
 * 编辑器富媒体上传状态钩子（中文主编辑器与英文译文编辑器共用）。
 * 静默态零存在感；仅在上传中/兼容提示/报错时按需显现，并支持 AbortController 随时取消。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/http";
import { useMediaStorageConfig } from "../../api/queries";
import { uploadArticleMediaFile, uploadPosterBlob } from "./media-preprocess";

export interface EditorMediaStatus {
  kind: "idle" | "uploading" | "ok" | "warn" | "err";
  text: string;
  percent?: number;
  needsS3Setup?: boolean;
}

const IDLE_STATUS: EditorMediaStatus = { kind: "idle", text: "" };

export function useEditorMediaUpload(onInsertMarkdown: (markdown: string) => void) {
  const storageQuery = useMediaStorageConfig();
  const storageMode = storageQuery.data?.mode ?? "local";
  const storageModeRef = useRef(storageMode);
  storageModeRef.current = storageMode;

  const insertRef = useRef(onInsertMarkdown);
  insertRef.current = onInsertMarkdown;

  const abortRef = useRef<AbortController | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [status, setStatus] = useState<EditorMediaStatus>(IDLE_STATUS);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    };
  }, []);

  const scheduleAutoClear = useCallback((ms: number) => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => setStatus(IDLE_STATUS), ms);
  }, []);

  const cancelUpload = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus(IDLE_STATUS);
  }, []);

  const clearStatus = useCallback(() => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    setStatus(IDLE_STATUS);
  }, []);

  const handleFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const insertedMarkdowns: string[] = [];
      const warnings: string[] = [];

      try {
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i]!;
          const prefix = files.length > 1 ? `[${i + 1}/${files.length}] ` : "";
          const result = await uploadArticleMediaFile(file, {
            storageMode: storageModeRef.current,
            signal: controller.signal,
            onStage: (stage, percent) => {
              setStatus({ kind: "uploading", text: `${prefix}${stage}`, percent });
            },
          });
          insertedMarkdowns.push(result.markdown);
          warnings.push(...result.warnings);
        }

        if (insertedMarkdowns.length > 0) {
          // 连续拖入 2 张图片时放在同一段落内，前台自动渲染并排双图对比组
          const snippet = insertedMarkdowns.length === 2 ? insertedMarkdowns.join("\n") : insertedMarkdowns.join("\n\n");
          insertRef.current(snippet);
        }

        if (warnings.length > 0) {
          setStatus({ kind: "warn", text: `已插入正文。提示：${warnings[0]}` });
        } else {
          setStatus({
            kind: "ok",
            text: insertedMarkdowns.length > 1 ? `已插入 ${insertedMarkdowns.length} 个媒体文件` : "已插入正文",
          });
          scheduleAutoClear(2600);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          setStatus(IDLE_STATUS);
          return;
        }
        const needsS3Setup =
          err instanceof ApiError &&
          (err.code === "media-video-requires-s3" || err.code === "media-storage-unconfigured");
        setStatus({
          kind: "err",
          text: err instanceof Error ? err.message : "媒体上传失败，请稍后重试",
          needsS3Setup,
        });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [scheduleAutoClear],
  );

  /** 供 Milkdown `/image` 块内置上传按钮回调，返回带元信息的 URL。 */
  const uploadForMilkdownBlock = useCallback(async (file: File): Promise<string> => {
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await uploadArticleMediaFile(file, {
        storageMode: storageModeRef.current,
        signal: controller.signal,
        onStage: (stage, percent) => setStatus({ kind: "uploading", text: stage, percent }),
      });
      if (result.warnings.length > 0) {
        setStatus({ kind: "warn", text: `已上传。提示：${result.warnings[0]}` });
      } else {
        setStatus({ kind: "ok", text: "图片已上传" });
        scheduleAutoClear(2400);
      }
      return result.url;
    } catch (err) {
      const needsS3Setup =
        err instanceof ApiError &&
        (err.code === "media-video-requires-s3" || err.code === "media-storage-unconfigured");
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "上传失败",
        needsS3Setup,
      });
      throw err;
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [scheduleAutoClear]);

  /** 供视频块「将当前帧设为封面」按钮回调。 */
  const uploadVideoPoster = useCallback(
    async (posterBlob: Blob): Promise<string> => {
      setStatus({ kind: "uploading", text: "正在更新视频封面帧…" });
      try {
        const posterUrl = await uploadPosterBlob(posterBlob, {
          storageMode: storageModeRef.current,
        });
        setStatus({ kind: "ok", text: "视频封面已更新（文章分享卡片也会同步使用此封面）" });
        scheduleAutoClear(2600);
        return posterUrl;
      } catch (err) {
        setStatus({
          kind: "err",
          text: err instanceof Error ? err.message : "更新封面失败",
        });
        throw err;
      }
    },
    [scheduleAutoClear],
  );

  return {
    storageMode,
    status,
    uploading: status.kind === "uploading",
    handleFiles,
    uploadForMilkdownBlock,
    uploadVideoPoster,
    cancelUpload,
    clearStatus,
  };
}
