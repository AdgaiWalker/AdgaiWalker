import { Suspense, forwardRef, lazy } from "react";
import type { EditorCursorState, LiveMarkdownEditorHandle, LiveMarkdownEditorProps } from "./editor-contract";

export type { EditorCursorState, LiveMarkdownEditorHandle, LiveMarkdownEditorProps };

const LazyMilkdownCrepeCanvas = lazy(() => import("./MilkdownCrepeCanvas"));

export const LiveMarkdownEditor = forwardRef<LiveMarkdownEditorHandle, LiveMarkdownEditorProps>(function LiveMarkdownEditor(props, ref) {
  return (
    <Suspense fallback={<div className="editor-canvas editor-loading" aria-busy="true" aria-label={props.ariaLabel ?? "文章正文"} />}>
      <LazyMilkdownCrepeCanvas ref={ref} {...props} />
    </Suspense>
  );
});
