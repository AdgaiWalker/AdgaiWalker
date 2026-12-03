import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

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
  const valueRef = useRef(value);
  valueRef.current = value;
  const rafRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    replaceRange: (from, to, insert, nextCursor) => {
      const current = valueRef.current;
      onChange(current.slice(0, from) + insert + current.slice(to));
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
    },
  }), [onChange]);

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
