import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState, Prec, type Range } from "@codemirror/state";
import {
  Decoration, type DecorationSet, EditorView, keymap, placeholder as cmPlaceholder, ViewPlugin, type ViewUpdate,
} from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

export interface LiveMarkdownEditorHandle {
  focus: () => void;
  replaceRange: (from: number, to: number, insert: string, nextCursor: number) => void;
}

export interface LiveMarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  forceCodeMirror?: boolean;
  onCursorActivity?: (state: { cursor: number; coords: { top: number; left: number } | null }) => void;
  onSuggestKeyDown?: (event: KeyboardEvent) => boolean;
}

const WIKI_RE = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g;
const INLINE_TAG_RE = /(?:^|[\s，。；、（）()【】])(#([\p{L}\p{N}_-]{1,24}))(?=$|[\s，。；、！？,.!?:：（）()【】])/gu;
const HEX_TAG_RE = /^[0-9a-fA-F]{3,8}$/;
const HEADING_CLS: Record<string, string> = {
  ATXHeading1: "cm-md-h1",
  ATXHeading2: "cm-md-h2",
  ATXHeading3: "cm-md-h3",
  ATXHeading4: "cm-md-h3",
};

function buildLiveDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc, selection } = state;
  const activeLines = new Set<number>();
  for (const r of selection.ranges) {
    const startLn = doc.lineAt(r.from).number;
    const endLn = doc.lineAt(r.to).number;
    for (let ln = startLn; ln <= endLn; ln++) activeLines.add(ln);
  }

  const decos: Array<Range<Decoration>> = [];
  const lineAdd = (ln: number, cls: string) => decos.push(Decoration.line({ class: cls }).range(doc.line(ln).from));
  const hide = (from: number, to: number) => {
    if (to > from && doc.lineAt(from).number === doc.lineAt(to).number) decos.push(Decoration.replace({}).range(from, to));
  };
  const codeLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        const { name, from: nf, to: nt } = node;
        const startLn = doc.lineAt(nf).number;
        const endLn = doc.lineAt(nt).number;
        const isInactive = !activeLines.has(startLn);

        if (HEADING_CLS[name]) {
          lineAdd(startLn, HEADING_CLS[name]!);
        } else if (name === "Blockquote" || name === "FencedCode") {
          const cls = name === "FencedCode" ? "cm-md-codeblock" : "cm-md-quote";
          for (let ln = startLn; ln <= endLn; ln++) {
            lineAdd(ln, cls);
            if (name === "FencedCode") codeLines.add(ln);
          }
        } else if (name === "StrongEmphasis" && nt > nf) {
          decos.push(Decoration.mark({ class: "cm-md-strong" }).range(nf, nt));
        } else if (name === "Emphasis" && nt > nf) {
          decos.push(Decoration.mark({ class: "cm-md-em" }).range(nf, nt));
        } else if (name === "InlineCode" && nt > nf) {
          decos.push(Decoration.mark({ class: "cm-md-code" }).range(nf, nt));
        } else if ((name === "Link" || name === "URL") && nt > nf) {
          decos.push(Decoration.mark({ class: "cm-md-link" }).range(nf, nt));
        } else if (isInactive && (name === "HeaderMark" || name === "QuoteMark")) {
          const line = doc.line(startLn);
          const hasTrailingSpace = doc.sliceString(nt, nt + 1) === " ";
          const endPos = hasTrailingSpace ? Math.min(line.to, nt + 1) : nt;
          if (line.text.slice(endPos - line.from).trim().length > 0) hide(nf, endPos);
        } else if (isInactive && (name === "EmphasisMark" || (name === "CodeMark" && node.node.parent?.name === "InlineCode"))) {
          hide(nf, nt);
        }
      },
    });

    for (let ln = doc.lineAt(from).number; ln <= doc.lineAt(to).number; ln++) {
      if (codeLines.has(ln)) continue;
      const line = doc.line(ln);
      const isInactive = !activeLines.has(ln);
      WIKI_RE.lastIndex = 0;
      for (let m = WIKI_RE.exec(line.text); m; m = WIKI_RE.exec(line.text)) {
        const wf = line.from + m.index;
        const wt = wf + m[0].length;
        decos.push(Decoration.mark({ class: "cm-md-wikilink" }).range(wf, wt));
        if (isInactive) {
          const openLen = m[2] ? 2 + m[1]!.length + 1 : 2;
          hide(wf, wf + openLen);
          hide(wt - 2, wt);
        }
      }
      INLINE_TAG_RE.lastIndex = 0;
      for (let m = INLINE_TAG_RE.exec(line.text); m; m = INLINE_TAG_RE.exec(line.text)) {
        if (HEX_TAG_RE.test(m[2]!) || /^\d+$/.test(m[2]!)) continue;
        const tf = line.from + m.index + (m[0].length - m[1]!.length);
        decos.push(Decoration.mark({ class: "cm-md-tag" }).range(tf, tf + m[1]!.length));
      }
    }
  }
  return Decoration.set(decos, true);
}

const obsidianLivePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildLiveDecorations(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = buildLiveDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

export const LiveMarkdownEditor = forwardRef<LiveMarkdownEditorHandle, LiveMarkdownEditorProps>(function LiveMarkdownEditor(
  { value, onChange, placeholder = "开始写作…", ariaLabel = "文章正文", forceCodeMirror = false, onCursorActivity, onSuggestKeyDown },
  ref,
) {
  const isJsdom = !forceCodeMirror && typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);
  const hostRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const callbacksRef = useRef({ onChange, onCursorActivity, onSuggestKeyDown });
  callbacksRef.current = { onChange, onCursorActivity, onSuggestKeyDown };
  const [mountVersion, setMountVersion] = useState(0);

  const emitCursor = (view: EditorView) => {
    const head = view.state.selection.main.head;
    const host = hostRef.current;
    let rect: { left: number; bottom: number } | null = null;
    if (host) {
      try { rect = view.coordsAtPos(head); } catch { rect = null; }
    }
    const coords = rect && host
      ? (() => {
          const box = host.getBoundingClientRect();
          return {
            top: Math.max(8, rect.bottom - box.top + 6),
            left: Math.max(12, Math.min(rect.left - box.left, Math.max(12, host.clientWidth - 260))),
          };
        })()
      : null;
    callbacksRef.current.onCursorActivity?.({ cursor: head, coords });
  };

  useEffect(() => {
    if (isJsdom || !hostRef.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        markdown(),
        cmPlaceholder(placeholder),
        obsidianLivePlugin,
        EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
        Prec.highest(EditorView.domEventHandlers({ keydown: (e) => callbacksRef.current.onSuggestKeyDown?.(e) ?? false })),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) callbacksRef.current.onChange(u.state.doc.toString());
          if (u.docChanged || u.selectionSet) emitCursor(u.view);
        }),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setMountVersion((v) => v + 1);
    return () => { view.destroy(); viewRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isJsdom, ariaLabel, placeholder]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value, mountVersion]);

  useImperativeHandle(ref, () => ({
    focus: () => (viewRef.current ? viewRef.current.focus() : textareaRef.current?.focus()),
    replaceRange: (from, to, insert, nextCursor) => {
      const view = viewRef.current;
      if (view) {
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: nextCursor } });
        view.focus();
        return;
      }
      const next = value.slice(0, from) + insert + value.slice(to);
      callbacksRef.current.onChange(next);
      requestAnimationFrame(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(nextCursor, nextCursor); });
    },
  }), [value]);

  if (isJsdom) {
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
  }
  return <div ref={hostRef} className="cm-live-editor" />;
});
