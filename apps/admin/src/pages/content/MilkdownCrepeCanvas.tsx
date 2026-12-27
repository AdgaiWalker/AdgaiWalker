import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { blockEdit } from "@milkdown/crepe/feature/block-edit";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { cursor } from "@milkdown/crepe/feature/cursor";
import { imageBlock } from "@milkdown/crepe/feature/image-block";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { placeholder as placeholderFeature } from "@milkdown/crepe/feature/placeholder";
import { table } from "@milkdown/crepe/feature/table";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import "@milkdown/crepe/theme/common/prosemirror.css";
import "@milkdown/crepe/theme/common/reset.css";
import "@milkdown/crepe/theme/common/block-edit.css";
import "@milkdown/crepe/theme/common/code-mirror.css";
import "@milkdown/crepe/theme/common/cursor.css";
import "@milkdown/crepe/theme/common/image-block.css";
import "@milkdown/crepe/theme/common/link-tooltip.css";
import "@milkdown/crepe/theme/common/list-item.css";
import "@milkdown/crepe/theme/common/placeholder.css";
import "@milkdown/crepe/theme/common/table.css";
import "@milkdown/crepe/theme/common/toolbar.css";
import "@milkdown/crepe/theme/frame.css";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { TextSelection } from "@milkdown/kit/prose/state";
import { insert as insertMarkdownMacro, replaceAll } from "@milkdown/kit/utils";
import { parseExternalVideoUrl } from "@walker/shared/media";
import { resolveMediaPreviewUrl } from "../../api/media";
import { useImeEnterGuard } from "../../shared/useUxGuard";
import type { LiveMarkdownEditorHandle, LiveMarkdownEditorProps } from "./editor-contract";
import { normalizeMilkdownMarkdown } from "./milkdown-markdown";
import { ensureTrailingParagraph, walkerMediaFeature } from "./milkdown-media-feature";

const DEFAULT_PLACEHOLDER = "开始写作，输入 / 插入格式，输入 [[ 链接站内文章，直接粘贴或拖入图片与视频…";
const MEDIA_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|mp4|webm|mov|m4v)$/i;
const normalizeTrailingNewlines = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\n+$/, "");

function extractMediaFiles(list: DataTransfer | null): File[] {
  if (!list) return [];
  const files: File[] = [];
  if (list.files && list.files.length > 0) {
    for (const file of Array.from(list.files)) {
      if (file.type.startsWith("image/") || file.type.startsWith("video/") || MEDIA_FILE_EXT_RE.test(file.name)) {
        files.push(file);
      }
    }
  } else if (list.items && list.items.length > 0) {
    for (const item of Array.from(list.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file && (file.type.startsWith("image/") || file.type.startsWith("video/") || MEDIA_FILE_EXT_RE.test(file.name))) {
        files.push(file);
      }
    }
  }
  return files;
}

export const MilkdownCrepeCanvas = forwardRef<LiveMarkdownEditorHandle, LiveMarkdownEditorProps>(function MilkdownCrepeCanvas(
  {
    value,
    onChange,
    placeholder = DEFAULT_PLACEHOLDER,
    ariaLabel = "文章正文",
    onCursorActivity,
    onSuggestKeyDown,
    onMediaFiles,
    onUploadImage,
    onUploadPoster,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<CrepeBuilder | null>(null);
  const readyRef = useRef(false);
  const syncingExternalRef = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const lastEmittedRef = useRef(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCursorActivityRef = useRef(onCursorActivity);
  onCursorActivityRef.current = onCursorActivity;
  const onSuggestKeyDownRef = useRef(onSuggestKeyDown);
  onSuggestKeyDownRef.current = onSuggestKeyDown;
  const onMediaFilesRef = useRef(onMediaFiles);
  onMediaFilesRef.current = onMediaFiles;
  const onUploadImageRef = useRef(onUploadImage);
  onUploadImageRef.current = onUploadImage;
  const onUploadPosterRef = useRef(onUploadPoster);
  onUploadPosterRef.current = onUploadPoster;
  const ariaLabelRef = useRef(ariaLabel);
  ariaLabelRef.current = ariaLabel;

  const [dropActive, setDropActive] = useState(false);
  const dragDepthRef = useRef(0);
  const { compositionProps, isImeEnter } = useImeEnterGuard();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let created = false;
    host.innerHTML = "";

    const emitCursor = (ctx: Ctx) => {
      if (!readyRef.current || disposed) return;
      try {
        const view = ctx.get(editorViewCtx);
        const { $from } = view.state.selection;
        const text = $from.parent.textBetween(0, $from.parentOffset, "\ufffc", "\ufffc");
        const basePos = $from.start();
        let coords: { top: number; left: number } | null = null;
        const sheet = host.closest(".editor-sheet") ?? host;
        if (sheet && typeof view.coordsAtPos === "function") {
          const caret = view.coordsAtPos($from.pos);
          const rect = sheet.getBoundingClientRect();
          coords = {
            top: Math.max(44, Math.round(caret.bottom - rect.top + 6)),
            left: Math.max(16, Math.min(Math.round(caret.left - rect.left), Math.max(16, rect.width - 280))),
          };
        }
        onCursorActivityRef.current?.({ cursor: text.length, text, basePos, coords });
      } catch {
        // 挂载或销毁切换期间忽略选区读取
      }
    };

    lastEmittedRef.current = valueRef.current;

    const crepe = new CrepeBuilder({
      root: host,
      defaultValue: valueRef.current,
    })
      .addFeature(cursor)
      .addFeature(listItem)
      .addFeature(imageBlock, {
        inlineUploadButton: "上传图片",
        inlineUploadPlaceholderText: "或粘贴图片链接",
        blockUploadButton: "上传图片或视频",
        blockUploadPlaceholderText: "或粘贴链接",
        blockCaptionPlaceholderText: "添加图注说明（可选）",
        blockConfirmButton: "确认",
        onUpload: async (file: File) => {
          if (onUploadImageRef.current) return onUploadImageRef.current(file);
          return URL.createObjectURL(file);
        },
        proxyDomURL: (url: string) => resolveMediaPreviewUrl(url),
      })
      .addFeature(walkerMediaFeature, {
        onUploadPoster: (blob: Blob) => {
          if (!onUploadPosterRef.current) return Promise.reject(new Error("poster upload unavailable"));
          return onUploadPosterRef.current(blob);
        },
      })
      .addFeature(linkTooltip, {
        inputPlaceholder: "输入或粘贴链接…",
        editButton: "编辑",
        removeButton: "移除",
        confirmButton: "确认",
      })
      .addFeature(blockEdit)
      .addFeature(toolbar)
      .addFeature(table)
      .addFeature(codeMirror)
      .addFeature(placeholderFeature, { text: placeholder, mode: "block" });

    crepe.on((listener) => {
      listener
        .mounted((ctx) => {
          if (disposed) return;
          try {
            const view = ctx.get(editorViewCtx);
            view.dom.setAttribute("aria-label", ariaLabelRef.current);
            ensureTrailingParagraph(view);
          } catch {
            // 忽略未就绪视图
          }
        })
        .markdownUpdated((_ctx, markdown) => {
          if (!readyRef.current || syncingExternalRef.current || disposed) return;
          const normalized = normalizeMilkdownMarkdown(markdown);
          if (normalizeTrailingNewlines(normalized) === normalizeTrailingNewlines(lastEmittedRef.current)) return;
          lastEmittedRef.current = normalized;
          onChangeRef.current(normalized);
        })
        .selectionUpdated((ctx) => emitCursor(ctx))
        .updated((ctx) => emitCursor(ctx))
        .focus((ctx) => emitCursor(ctx));
    });

    void crepe
      .create()
      .then(() => {
        created = true;
        if (disposed) {
          void crepe.destroy().catch(() => undefined);
          return;
        }
        crepeRef.current = crepe;
        readyRef.current = true;
        host.setAttribute("data-editor-ready", "true");
      })
      .catch((err) => {
        if (!disposed) console.error("[MilkdownCrepeCanvas] init failed:", err);
      });

    return () => {
      disposed = true;
      readyRef.current = false;
      host.removeAttribute("data-editor-ready");
      if (crepeRef.current === crepe) crepeRef.current = null;
      if (created) {
        void crepe.destroy().catch(() => undefined);
      }
    };
  }, [placeholder]);

  useEffect(() => {
    const crepe = crepeRef.current;
    if (!crepe || !readyRef.current) return;
    if (normalizeTrailingNewlines(value) === normalizeTrailingNewlines(lastEmittedRef.current)) return;
    lastEmittedRef.current = value;
    syncingExternalRef.current = true;
    try {
      crepe.editor.action(replaceAll(value, true));
      crepe.editor.action((ctx) => {
        ensureTrailingParagraph(ctx.get(editorViewCtx));
      });
    } finally {
      syncingExternalRef.current = false;
    }
  }, [value]);

  useEffect(() => {
    const crepe = crepeRef.current;
    if (!crepe || !readyRef.current) return;
    try {
      crepe.editor.action((ctx) => {
        ctx.get(editorViewCtx).dom.setAttribute("aria-label", ariaLabel);
      });
    } catch {
      // 忽略未挂载阶段
    }
  }, [ariaLabel]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return;
        crepe.editor.action((ctx) => {
          ctx.get(editorViewCtx).focus();
        });
      },
      replaceRange: (from, to, insertText) => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return;
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const tr = view.state.tr.insertText(insertText, from, to);
          view.dispatch(tr);
          view.focus();
        });
      },
      insertMarkdown: (markdown) => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return;
        crepe.editor.action((ctx) => {
          insertMarkdownMacro(markdown, false)(ctx);
          ctx.get(editorViewCtx).focus();
        });
      },
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className={`walker-crepe${dropActive ? " is-drop-active" : ""}`}
      {...compositionProps}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        // 点击视频/图片下方空白区域时，直接把光标落到文末空段落，省去反复找行尾的困扰
        if (
          target === hostRef.current ||
          target.classList.contains("milkdown") ||
          target.classList.contains("ProseMirror")
        ) {
          crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const lastChildEl = view.dom.lastElementChild;
            if (lastChildEl && e.clientY <= lastChildEl.getBoundingClientRect().bottom) return;
            e.preventDefault();
            ensureTrailingParagraph(view);
            const endSel = TextSelection.atEnd(view.state.doc);
            view.dispatch(view.state.tr.setSelection(endSel).scrollIntoView());
            view.focus();
          });
        }
      }}
      onPasteCapture={(e) => {
        if (onMediaFilesRef.current) {
          const files = extractMediaFiles(e.clipboardData);
          if (files.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            onMediaFilesRef.current(files);
            return;
          }
        }
        // 粘贴独立 B 站 / YouTube 链接时自动清洗跟踪参数（?trackid=&spm_id_from=...）并立刻渲染为视频卡片
        const plain = e.clipboardData?.getData("text/plain")?.trim() ?? "";
        if (plain && !/\s/.test(plain)) {
          const embed = parseExternalVideoUrl(plain);
          const crepe = crepeRef.current;
          if (embed && crepe && readyRef.current) {
            e.preventDefault();
            e.stopPropagation();
            const cleanUrl = embed.scale ? `${embed.watchUrl}#scale=${embed.scale}` : embed.watchUrl;
            crepe.editor.action((ctx) => {
              insertMarkdownMacro(cleanUrl, false)(ctx);
              ctx.get(editorViewCtx).focus();
            });
          }
        }
      }}
      onDragEnterCapture={(e) => {
        if (!onMediaFilesRef.current) return;
        if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes("Files")) {
          dragDepthRef.current += 1;
          setDropActive(true);
        }
      }}
      onDragOverCapture={(e) => {
        if (!onMediaFilesRef.current) return;
        if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes("Files")) {
          e.preventDefault();
        }
      }}
      onDragLeaveCapture={() => {
        if (dragDepthRef.current > 0) dragDepthRef.current -= 1;
        if (dragDepthRef.current === 0) setDropActive(false);
      }}
      onDropCapture={(e) => {
        dragDepthRef.current = 0;
        setDropActive(false);
        if (!onMediaFilesRef.current) return;
        const files = extractMediaFiles(e.dataTransfer);
        if (files.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        onMediaFilesRef.current(files);
      }}
      onKeyDownCapture={(e) => {
        if (e.key === "Enter" && isImeEnter(e)) return;
        if (onSuggestKeyDownRef.current?.(e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    />
  );
});

export default MilkdownCrepeCanvas;
