import { forwardRef, useImperativeHandle, useRef } from "react";

export interface LiveMarkdownEditorHandle {
  focus: () => void;
  replaceRange: (from: number, to: number, insert: string, nextCursor: number) => void;
}

export interface LiveMarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  onCursorActivity?: (state: { cursor: number; coords: { top: number; left: number } | null }) => void;
  onSuggestKeyDown?: (event: KeyboardEvent) => boolean;
}

export const LiveMarkdownEditor = forwardRef<LiveMarkdownEditorHandle, LiveMarkdownEditorProps>(function LiveMarkdownEditor(
  { value, onChange, placeholder = "开始写作…", ariaLabel = "文章正文", onCursorActivity, onSuggestKeyDown },
  ref,
) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    replaceRange: (from, to, insert, nextCursor) => {
      onChange(value.slice(0, from) + insert + value.slice(to));
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
    },
  }), [value, onChange]);

  return (
    <textarea
      ref={textareaRef}
      aria-label={ariaLabel}
      className="editor-canvas editor-canvas-body"
      placeholder={placeholder}
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
        const cur = typeof e.target.selectionStart === "number" ? e.target.selectionStart : e.target.value.length;
        onCursorActivity?.({ cursor: cur, coords: null });
      }}
      onKeyDown={(e) => { if (onSuggestKeyDown?.(e.nativeEvent)) e.preventDefault(); }}
      onClick={(e) => onCursorActivity?.({ cursor: e.currentTarget.selectionStart ?? value.length, coords: null })}
      onKeyUp={(e) => onCursorActivity?.({ cursor: e.currentTarget.selectionStart ?? value.length, coords: null })}
    />
  );
});
