import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { blockEdit } from "@milkdown/crepe/feature/block-edit";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { cursor } from "@milkdown/crepe/feature/cursor";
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
import "@milkdown/crepe/theme/common/link-tooltip.css";
import "@milkdown/crepe/theme/common/list-item.css";
import "@milkdown/crepe/theme/common/placeholder.css";
import "@milkdown/crepe/theme/common/table.css";
import "@milkdown/crepe/theme/common/toolbar.css";
import "@milkdown/crepe/theme/frame.css";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { replaceAll } from "@milkdown/kit/utils";
import { useImeEnterGuard } from "../../shared/useUxGuard";
import type { LiveMarkdownEditorHandle, LiveMarkdownEditorProps } from "./editor-contract";
import { normalizeMilkdownMarkdown } from "./milkdown-markdown";

const DEFAULT_PLACEHOLDER = "开始写作，输入 / 插入格式，输入 [[ 链接站内文章…";

export const MilkdownCrepeCanvas = forwardRef<LiveMarkdownEditorHandle, LiveMarkdownEditorProps>(function MilkdownCrepeCanvas(
  { value, onChange, placeholder = DEFAULT_PLACEHOLDER, ariaLabel = "文章正文", onCursorActivity, onSuggestKeyDown },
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
  const ariaLabelRef = useRef(ariaLabel);
  ariaLabelRef.current = ariaLabel;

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
            ctx.get(editorViewCtx).dom.setAttribute("aria-label", ariaLabelRef.current);
          } catch {
            // 忽略未就绪视图
          }
        })
        .markdownUpdated((_ctx, markdown) => {
          if (!readyRef.current || syncingExternalRef.current || disposed) return;
          const normalized = normalizeMilkdownMarkdown(markdown);
          if (normalized === lastEmittedRef.current) return;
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
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    syncingExternalRef.current = true;
    try {
      crepe.editor.action(replaceAll(value, true));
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
      replaceRange: (from, to, insert) => {
        const crepe = crepeRef.current;
        if (!crepe || !readyRef.current) return;
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const tr = view.state.tr.insertText(insert, from, to);
          view.dispatch(tr);
          view.focus();
        });
      },
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className="walker-crepe"
      {...compositionProps}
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
