/**
 * 编辑器富媒体按需状态条 + 轻触发按钮（静默态零多余 chrome）。
 */
import { useRef } from "react";
import { Link } from "react-router-dom";
import { ImagePlus, X } from "lucide-react";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import type { EditorMediaStatus } from "./useEditorMediaUpload";

export function MediaPickerButton({
  disabled,
  onSelectFiles,
}: {
  disabled?: boolean;
  onSelectFiles: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <button
        type="button"
        className="series-pill"
        disabled={disabled}
        title="支持粘贴截图 (⌘V)、直接拖拽或点击选择图片/视频"
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlus size={13} aria-hidden="true" />
        <span>插入媒体</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime"
        className="sr-only-input"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          if (files.length > 0) onSelectFiles(files);
        }}
      />
    </>
  );
}

export function EditorMediaStatusBar({
  status,
  onCancel,
  onDismiss,
}: {
  status: EditorMediaStatus;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  if (status.kind === "idle") return null;

  const toneClass =
    status.kind === "err"
      ? "err"
      : status.kind === "warn"
        ? "warn"
        : status.kind === "ok"
          ? "ok"
          : "";

  return (
    <div
      className={`editor-media-strip ${toneClass}`.trim()}
      role={status.kind === "err" ? "alert" : "status"}
    >
      <span className="editor-media-strip-text">{status.text}</span>
      {status.kind === "uploading" && typeof status.percent === "number" ? (
        <span className="editor-media-progress" aria-hidden="true">
          <span className="editor-media-progress-bar" style={{ width: `${status.percent}%` }} />
        </span>
      ) : null}
      {status.needsS3Setup ? (
        <Link to={R.settingsMediaStorage} className="btn btn-ghost">
          去配置媒体存储
        </Link>
      ) : null}
      {status.kind === "uploading" ? (
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          取消
        </button>
      ) : (
        <button type="button" className="icon-btn" aria-label="关闭提示" onClick={onDismiss}>
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
