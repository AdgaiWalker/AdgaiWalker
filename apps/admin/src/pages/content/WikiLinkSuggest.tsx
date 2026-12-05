import { useEffect, useMemo, useRef, useState } from "react";

interface SuggestItem { slug: string; title: string; }
interface MatchState { start: number; end: number; query: string; }

function findOpenLink(source: string, cursor: number): MatchState | null {
  const m = source.slice(0, cursor).match(/\[\[([^\]|\n\ufffc]*)$/);
  return m ? { start: cursor - m[0].length, end: cursor, query: m[1] } : null;
}

export function WikiLinkSuggest({ cursor, text, basePos = 0, coords, body, currentSlug, items, onSelect, bindKeyHandler }: {
  cursor: number;
  text?: string;
  basePos?: number;
  coords: { top: number; left: number } | null;
  body: string;
  currentSlug: string;
  items: ReadonlyArray<SuggestItem>;
  onSelect: (from: number, to: number, linkText: string, nextCursor: number) => void;
  bindKeyHandler: (handler: (e: KeyboardEvent) => boolean) => void;
}) {
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  const source = text ?? body;
  const match = useMemo(() => findOpenLink(source, cursor), [source, cursor]);
  const matchKey = match ? `${basePos}:${match.start}` : null;

  useEffect(() => {
    setActiveIdx(0);
    if (!matchKey || matchKey !== dismissedKey) setDismissedKey(null);
  }, [matchKey, dismissedKey]);

  const open = Boolean(match && matchKey !== dismissedKey);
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
    const from = basePos + match.start;
    const to = basePos + match.end;
    onSelect(from, to, link, from + link.length);
  };

  const ref = useRef({ open, candidates, activeIdx, matchKey, apply });
  ref.current = { open, candidates, activeIdx, matchKey, apply };

  useEffect(() => {
    bindKeyHandler((e: KeyboardEvent) => {
      const s = ref.current;
      if (!s.open) return false;
      if (e.key === "Escape") {
        e.preventDefault();
        if (s.matchKey) setDismissedKey(s.matchKey);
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
