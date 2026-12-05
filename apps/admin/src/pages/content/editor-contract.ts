export interface LiveMarkdownEditorHandle {
  focus: () => void;
  replaceRange: (from: number, to: number, insert: string, nextCursor: number) => void;
}

export interface EditorCursorState {
  cursor: number;
  text?: string;
  basePos?: number;
  coords: { top: number; left: number } | null;
}

export interface LiveMarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  onCursorActivity?: (state: EditorCursorState) => void;
  onSuggestKeyDown?: (event: KeyboardEvent) => boolean;
}
