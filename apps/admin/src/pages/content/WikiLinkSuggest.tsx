import { useEffect, useMemo, useRef, useState } from "react";

interface SuggestItem { slug: string; title: string; }
interface MatchState { start: number; end: number; query: string; }

function findOpenLink(body: string, cursor: number): MatchState | null {
  const m = body.slice(0, cursor).match(/\[\[([^\]|\n]*)$/);
  return m ? { start: cursor - m[0].length, end: cursor, query: m[1] } : null;
}

export function WikiLinkSuggest({ cursor, coords, body, currentSlug, items, onSelect, bindKeyHandler }: {
  cursor: number;
  coords: { top: number; left: number } | null;
  body: string;
  currentSlug: string;
  items: ReadonlyArray<SuggestItem>;
  onSelect: (from: number, to: number, linkText: string, nextCursor: number) => void;
  bindKeyHandler: (handler: (e: KeyboardEvent) => boolean) => void;
}) {
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  const match = useMemo(() => findOpenLink(body, cursor), [body, cursor]);

  useEffect(() => {
    setActiveIdx(0);
    if (!match || match.start !== dismissedAt) setDismissedAt(null);
  }, [match?.start, dismissedAt]);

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
    onSelect(match.start, match.end, link, match.start + link.length);
  };

  const ref = useRef({ open, candidates, activeIdx, match, apply });
  ref.current = { open, candidates, activeIdx, match, apply };

  useEffect(() => {
    bindKeyHandler((e: KeyboardEvent) => {
      const s = ref.current;
      if (!s.open) return false;
      if (e.key === "Escape") {
        e.preventDefault();
        if (s.match) setDismissedAt(s.match.start);
        return true;
      }
      if (!s.candidates.length) return false;
      if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => (i + 1) % s.candidates.length); return true; }
      if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => (i - 1 + s.candidates.length) % s.candidates.length); return true; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); s.apply(s.candidates[s.activeIdx] ?? s.candidates[0]!); return true; }
      return false;
    });
  }, [bindKeyHandler]);

  if (!open || candidates.length === 0) return null;
  const pos = coords ?? { top: 88, left: 26 };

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
