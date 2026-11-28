import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

interface SuggestItem { slug: string; title: string; }
interface MatchState { start: number; end: number; query: string; }

function findOpenLink(body: string, cursor: number): MatchState | null {
  const m = body.slice(0, cursor).match(/\[\[([^\]|\n]*)$/);
  return m ? { start: cursor - m[0].length, end: cursor, query: m[1] } : null;
}

function measureCaretPos(el: HTMLTextAreaElement, index: number): { top: number; left: number } {
  const cs = window.getComputedStyle(el);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed", left: "-9999px", top: "0", visibility: "hidden", boxSizing: "border-box",
    width: `${el.clientWidth || 640}px`, padding: cs.padding, border: cs.border,
    font: cs.font, letterSpacing: cs.letterSpacing, lineHeight: cs.lineHeight,
    whiteSpace: "pre-wrap", wordWrap: "break-word",
  });
  mirror.append(document.createTextNode(el.value.slice(0, index)));
  const span = document.createElement("span");
  span.textContent = "\u200b";
  mirror.append(span);
  document.body.append(mirror);
  try {
    const rawTop = el.offsetTop + span.offsetTop - el.scrollTop;
    const rawLeft = el.offsetLeft + span.offsetLeft - el.scrollLeft;
    const maxBottom = el.offsetTop + (el.clientHeight || 360);
    const top = rawTop + 220 > maxBottom && rawTop > 220 ? rawTop - 208 : rawTop + 26;
    const left = Math.max(16, Math.min(rawLeft, Math.max(16, (el.clientWidth || 360) - 240)));
    return { top: Math.max(48, top), left };
  } finally { mirror.remove(); }
}

export function WikiLinkSuggest({ textareaRef, body, currentSlug, items, onSelect }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  body: string;
  currentSlug: string;
  items: ReadonlyArray<SuggestItem>;
  onSelect: (nextBody: string, nextCursor: number) => void;
}) {
  const [match, setMatch] = useState<MatchState | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [pos, setPos] = useState({ top: 96, left: 26 });

  const syncMatch = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return setMatch(null);
    const cursor = typeof el.selectionStart === "number" ? el.selectionStart : body.length;
    const found = findOpenLink(body, cursor);
    setMatch(found);
    if (found) setPos(measureCaretPos(el, found.start));
    if (!found || found.start !== dismissedAt) setDismissedAt(null);
  }, [textareaRef, body, dismissedAt]);

  useEffect(() => { syncMatch(); setActiveIdx(0); }, [syncMatch]);

  const open = Boolean(match && match.start !== dismissedAt);
  const candidates = useMemo(() => {
    if (!open || !match) return [];
    const q = match.query.trim().toLowerCase();
    return items
      .filter((it) => it.slug !== currentSlug && (!q || it.slug.toLowerCase().includes(q) || it.title.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [open, match, items, currentSlug]);

  const apply = (picked: SuggestItem) => {
    if (!match) return;
    const link = `[[${picked.slug}]]`;
    setMatch(null);
    onSelect(body.slice(0, match.start) + link + body.slice(match.end), match.start + link.length);
  };

  const ref = useRef({ open, candidates, activeIdx, match, apply, syncMatch });
  ref.current = { open, candidates, activeIdx, match, apply, syncMatch };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const s = ref.current;
      if (!s.open) return;
      if (e.key === "Escape") { e.preventDefault(); if (s.match) setDismissedAt(s.match.start); return; }
      if (!s.candidates.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => (i + 1) % s.candidates.length); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => (i - 1 + s.candidates.length) % s.candidates.length); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); s.apply(s.candidates[s.activeIdx] ?? s.candidates[0]!); }
    };
    const onMove = () => ref.current.syncMatch();
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("keyup", onMove);
    el.addEventListener("click", onMove);
    el.addEventListener("scroll", onMove);
    return () => {
      el.removeEventListener("keydown", onKeyDown); el.removeEventListener("keyup", onMove);
      el.removeEventListener("click", onMove); el.removeEventListener("scroll", onMove);
    };
  }, [textareaRef]);

  if (!open || candidates.length === 0) return null;

  return (
    <div className="wiki-suggest" role="listbox" aria-label="双链文章补全" style={{ top: pos.top, left: pos.left }}>
      {candidates.map((it, idx) => (
        <button key={it.slug} type="button" role="option" aria-selected={idx === activeIdx}
          className={`cmd-item ${idx === activeIdx ? "is-active" : ""}`}
          onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActiveIdx(idx)} onClick={() => apply(it)}>
          <span className="cmd-label">{it.title}</span>
          <span className="cmd-hint mono muted">{it.slug}</span>
        </button>
      ))}
    </div>
  );
}
