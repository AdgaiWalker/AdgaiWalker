import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { sortSeriesMembers, type ContentLedgerEntry } from "@walker/shared";
import { downloadTextFile, exportAdminContent, useMutateSeries, useSaveContent } from "../../api/queries";
import { autoSlug, buildContinuationDraft, computeNextSeriesOrder } from "../../shared/frontmatter";
import { ADMIN_ROUTES as R } from "../../shared/routes";

interface SeriesPopoverProps {
  currentSlug: string;
  currentTitle: string;
  currentSeries: string;
  currentOrder: number | null;
  parsedType: string;
  parsedHall: string;
  parsedDomain: string;
  ledgerItems: ReadonlyArray<ContentLedgerEntry>;
  existingSeries: readonly string[];
  existingSlugs: ReadonlySet<string>;
  onCommitSeries: (series: string, order: number | null) => void;
  onSeriesMutated: (series: string, order: number | null) => void;
  onStatus: (msg: string) => void;
}

export function SeriesPopover(props: SeriesPopoverProps) {
  const {
    currentSlug, currentTitle, currentSeries, currentOrder,
    parsedType, parsedHall, parsedDomain, ledgerItems, existingSeries, existingSlugs,
    onCommitSeries, onSeriesMutated, onStatus,
  } = props;
  const navigate = useNavigate();
  const seriesMut = useMutateSeries();
  const saveMut = useSaveContent();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [seriesInput, setSeriesInput] = useState(currentSeries);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeSeries = currentSeries.trim();

  useEffect(() => { setSeriesInput(currentSeries); }, [currentSeries]);

  useEffect(() => {
    if (!open) { setRenaming(false); setConfirmDissolve(false); setError(null); return; }
    const onDown = (e: PointerEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { if (renaming) setRenaming(false); else setOpen(false); } };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onEsc); };
  }, [open, renaming]);

  const members = useMemo(() => {
    if (!activeSeries) return [];
    const list = ledgerItems
      .filter((i) => i.slug !== currentSlug && (i.series?.trim() ?? "") === activeSeries)
      .map((i) => ({ slug: i.slug, title: i.title || i.slug, date: i.updatedAt, seriesOrder: i.seriesOrder ?? null }));
    list.push({ slug: currentSlug, title: currentTitle || currentSlug, date: "", seriesOrder: currentOrder });
    return sortSeriesMembers(list);
  }, [activeSeries, ledgerItems, currentSlug, currentTitle, currentOrder]);

  const displayOrder = currentOrder ?? (members.findIndex((m) => m.slug === currentSlug) + 1);
  const suggestions = useMemo(() => {
    const q = seriesInput.trim().toLowerCase();
    return existingSeries.filter((s) => s !== activeSeries && (!q || s.toLowerCase().includes(q))).slice(0, 6);
  }, [existingSeries, activeSeries, seriesInput]);

  const commitSeries = (rawVal: string) => {
    const next = rawVal.trim();
    if (next === activeSeries) return;
    if (!next) { onCommitSeries("", null); return; }
    onCommitSeries(next, computeNextSeriesOrder(ledgerItems, next, { slug: currentSlug, series: currentSeries, seriesOrder: currentOrder }, true));
  };

  const runOp = async (fallback: string, fn: () => Promise<void>) => {
    setError(null);
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : fallback); }
  };

  const handleMove = (idx: number, delta: -1 | 1) => runOp("排序失败", async () => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= members.length) return;
    const orderedSlugs = members.map((m) => m.slug);
    [orderedSlugs[idx], orderedSlugs[nextIdx]] = [orderedSlugs[nextIdx]!, orderedSlugs[idx]!];
    await seriesMut.mutateAsync({ action: "reorder", series: activeSeries, orderedSlugs });
    const selfIdx = orderedSlugs.indexOf(currentSlug);
    if (selfIdx >= 0) onSeriesMutated(activeSeries, selfIdx + 1);
  });

  const handleContinue = () => runOp("续篇创建失败", async () => {
    const nextSlug = autoSlug(currentSlug, existingSlugs);
    const nextOrder = computeNextSeriesOrder(ledgerItems, activeSeries, { slug: currentSlug, series: currentSeries, seriesOrder: currentOrder });
    const raw = buildContinuationDraft({
      title: "", slug: nextSlug, sourceSlug: currentSlug, sourceTitle: currentTitle,
      type: parsedType, hall: parsedHall, domain: parsedDomain, series: activeSeries, seriesOrder: nextOrder,
    });
    await saveMut.mutateAsync({ slug: nextSlug, raw, expectedHash: null });
    setOpen(false);
    navigate(R.contentDetail(nextSlug));
  });

  const handleRename = (e: React.FormEvent) => {
    e.preventDefault();
    const to = renameValue.trim();
    if (!to || to === activeSeries) { setRenaming(false); return; }
    void runOp("改名失败", async () => {
      await seriesMut.mutateAsync({ action: "rename", from: activeSeries, to });
      onSeriesMutated(to, currentOrder); setSeriesInput(to); setRenaming(false);
    });
  };

  const handleExport = (format: "markdown" | "bundle") => runOp("导出失败", async () => {
    const res = await exportAdminContent({ series: activeSeries, format });
    if (format === "markdown" && "markdown" in res) { downloadTextFile(res.filename, res.markdown, "text/markdown;charset=utf-8"); onStatus("已导出系列合集"); }
    else if (format === "bundle" && "items" in res) { downloadTextFile(`${activeSeries}.json`, JSON.stringify(res, null, 2), "application/json"); onStatus("已导出系列包"); }
  });

  const handleDissolve = () => {
    if (!confirmDissolve) { setConfirmDissolve(true); return; }
    void runOp("解散失败", async () => {
      await seriesMut.mutateAsync({ action: "dissolve", series: activeSeries });
      onSeriesMutated("", null); setSeriesInput(""); setConfirmDissolve(false); setOpen(false);
    });
  };

  return (
    <div className="popover-anchor" ref={rootRef}>
      <button type="button" className="series-pill" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {activeSeries ? `${activeSeries} · #${displayOrder}/${members.length}` : "+ 系列"}
      </button>
      {open ? (
        <div className="inline-popover inline-popover-left stack" role="dialog" aria-label="系列管理">
          <input
            type="text" aria-label="系列名称" placeholder="输入或选择系列…" value={seriesInput}
            onChange={(e) => setSeriesInput(e.target.value)} onBlur={() => commitSeries(seriesInput)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitSeries(seriesInput); } }}
          />
          {suggestions.length > 0 ? (
            <div className="chip-row">
              {suggestions.map((s) => (
                <button key={s} type="button" className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => { setSeriesInput(s); commitSeries(s); }}>{s}</button>
              ))}
            </div>
          ) : null}
          {activeSeries ? (
            <>
              <ul className="series-member-list">
                {members.map((m, idx) => (
                  <li key={m.slug} className={`series-member-row ${m.slug === currentSlug ? "is-current" : ""}`}>
                    <span className="mono muted">#{idx + 1}</span>
                    {m.slug === currentSlug ? <span className="series-member-title">{m.title}</span> : <Link to={R.contentDetail(m.slug)} className="series-member-title" onClick={() => setOpen(false)}>{m.title}</Link>}
                    <button type="button" className="icon-btn" aria-label={`上移 ${m.title}`} disabled={idx === 0 || seriesMut.isPending} onClick={() => void handleMove(idx, -1)}><ArrowUp size={12} aria-hidden="true" /></button>
                    <button type="button" className="icon-btn" aria-label={`下移 ${m.title}`} disabled={idx === members.length - 1 || seriesMut.isPending} onClick={() => void handleMove(idx, 1)}><ArrowDown size={12} aria-hidden="true" /></button>
                  </li>
                ))}
              </ul>
              {renaming ? (
                <form className="inline-popover-form" onSubmit={handleRename}>
                  <input type="text" autoFocus aria-label="新系列名称" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} />
                  <button type="submit" className="btn btn-primary" disabled={seriesMut.isPending}>确定</button>
                </form>
              ) : null}
              <div className="series-actions-row">
                <button type="button" className="btn btn-primary" disabled={saveMut.isPending} onClick={() => void handleContinue()}><Plus size={13} aria-hidden="true" />续篇</button>
                <button type="button" className="btn" onClick={() => { setRenameValue(activeSeries); setRenaming((v) => !v); }}>改名</button>
                <button type="button" className="btn" onClick={() => void handleExport("markdown")}>导出 .md</button>
                <button type="button" className="btn" onClick={() => void handleExport("bundle")}>导出包</button>
                <button type="button" className="btn btn-ghost" onClick={() => { onCommitSeries("", null); setSeriesInput(""); setOpen(false); }}>移出</button>
                <button type="button" className="btn btn-danger" disabled={seriesMut.isPending} onClick={handleDissolve}>{confirmDissolve ? "确认解散" : "解散"}</button>
              </div>
            </>
          ) : null}
          {error ? <p className="error-text" role="alert" style={{ margin: 0 }}>{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
