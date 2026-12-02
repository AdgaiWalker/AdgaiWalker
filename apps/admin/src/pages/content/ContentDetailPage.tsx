import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
import { Network } from "lucide-react";
import type { ContentPlacementId, OpsContentDetail } from "@walker/shared";
import { CONTENT_PLACEMENTS, buildSocialCopyText, extractSummaryFromRaw, frontmatterForPlacement, placementOf } from "@walker/shared";
import { ApiError } from "../../api/http";
import {
  downloadTextFile, exportAdminContent, fetchContentDetail, useCancelContentRelease, useContent, useContentDetail,
  useContentVersion, useContentVersionHistory, useDeleteContent, useLatestContentRelease, usePrepareContentRelease, useReconcileContentRelease,
  useRecordSocialShare, useSaveContent, useTriggerContentRelease, useVerifyContentRelease,
} from "../../api/queries";
import { trackAdminUiEvent } from "../../api/telemetry";
import { Dialog } from "../../components/Dialog";
import { ErrorState, LoadingState } from "../../components/States";
import { parseDocFrontmatter, sanitizeMarkdownBody, updateDocFrontmatter } from "../../shared/frontmatter-core";
import { applySystemMetadata, promoteDraftForPublish, togglePrivacyMode } from "../../shared/frontmatter-workflows";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import { ContentEditorHeader, resolveReleaseStripView } from "./ContentEditorHeader";
import { ContentGraphDrawer } from "./ContentGraphDrawer";
import { ContentHistoryPanel } from "./ContentHistoryPanel";
import { LiveMarkdownEditor, type LiveMarkdownEditorHandle } from "./LiveMarkdownEditor";
import { SeriesPopover } from "./SeriesPopover";
import { WikiLinkSuggest } from "./WikiLinkSuggest";

const RELEASE_POLL_INTERVAL_MS = 5_000;
const VERIFYING_FRESH_WINDOW_MS = 10 * 60_000;
const COPY_FEEDBACK_MS = 2_000;

export function ContentDetailPage() {
  const { slug = "" } = useParams();
  const query = useContentDetail(slug);
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState error={query.error} retry={query.refetch} />;
  return query.data?.data ? <ContentCanvas key={query.data.data.slug} item={query.data.data} /> : null;
}

function ContentCanvas({ item }: { item: OpsContentDetail }) {
  const navigate = useNavigate();
  const saveMutation = useSaveContent();
  const deleteMutation = useDeleteContent();
  const prepareMutation = usePrepareContentRelease();
  const triggerMutation = useTriggerContentRelease();
  const verifyMutation = useVerifyContentRelease();
  const reconcileMutation = useReconcileContentRelease();
  const cancelMutation = useCancelContentRelease();
  const recordShareMutation = useRecordSocialShare(item.slug);

  const [draft, setDraft] = useState(item.raw);
  const [savedRaw, setSavedRaw] = useState(item.raw);
  const [baseHash, setBaseHash] = useState(item.hash || "");
  const [rawYamlMode, setRawYamlMode] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [conflict, setConflict] = useState<{ remoteRaw: string; remoteHash: string } | null>(null);
  const [publishedReleaseId, setPublishedReleaseId] = useState<string | null>(null);
  const [cursorState, setCursorState] = useState<{ cursor: number; coords: { top: number; left: number } | null }>({ cursor: 0, coords: null });
  const titleInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<LiveMarkdownEditorHandle>(null);
  const suggestKeyHandlerRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const bindKeyHandler = useCallback((fn: (e: KeyboardEvent) => boolean) => { suggestKeyHandlerRef.current = fn; }, []);

  const parsed = useMemo(() => parseDocFrontmatter(draft), [draft]);
  const displayTitle = parsed.title || item.title;
  const currentPlacement = placementOf({ type: parsed.type, hall: parsed.hall });

  useEffect(() => {
    if (!parsed.title.trim()) titleInputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [pollActive, setPollActive] = useState(false);
  const contentQuery = useContent();
  const latestRelease = useLatestContentRelease(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const versionQuery = useContentVersion(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const historyQuery = useContentVersionHistory(item.slug);

  const release = latestRelease.data;
  const stage = release?.stage;
  const isDirty = draft !== savedRaw;
  const isGitBusy = stage === "COMMITTING" || stage === "PUSHED";
  const verifyingFresh = stage === "VERIFYING" && Boolean(release?.updatedAt) && Date.now() - Date.parse(release!.updatedAt) < VERIFYING_FRESH_WINDOW_MS;
  const isStaleVerifying = stage === "VERIFYING" && !verifyingFresh;
  const isReleaseInFlight = isGitBusy || (verifyingFresh && !isDirty);
  const trackingNewRelease = Boolean(publishedReleaseId && (release?.id !== publishedReleaseId || (stage !== "PUBLISHED" && stage !== "FAILED")));

  useEffect(() => { setPollActive(isGitBusy || verifyingFresh || trackingNewRelease); }, [isGitBusy, verifyingFresh, trackingNewRelease]);
  const prevItemHashRef = useRef(item.hash);
  useEffect(() => {
    if (item.hash === prevItemHashRef.current) return;
    prevItemHashRef.current = item.hash;
    if (!isDirty && item.hash) { setDraft(item.raw); setSavedRaw(item.raw); setBaseHash(item.hash); }
  }, [item.raw, item.hash, isDirty]);

  const releaseStartMs = useMemo(() => {
    const ts = Date.parse(release?.updatedAt ?? release?.createdAt ?? "");
    return Number.isFinite(ts) ? ts : Date.now();
  }, [release?.id, release?.updatedAt, release?.createdAt]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isReleaseInFlight) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isReleaseInFlight]);
  const elapsedSec = isReleaseInFlight ? Math.max(0, Math.floor((nowMs - releaseStartMs) / 1_000)) : 0;

  const curPub = versionQuery.data?.currentPublicHash ?? null;
  const isTrackedOnSite = Boolean(versionQuery.data?.publishedHash || versionQuery.data?.indexedHash);
  const isLive = Boolean(curPub && (versionQuery.data?.publishedHash === curPub || versionQuery.data?.indexedHash === curPub)) && !isDirty && !isGitBusy;
  const versionCount = historyQuery.data?.versions?.length ?? 0;
  const ledgerItems = contentQuery.data?.data ?? [];
  const existingSlugs = useMemo(() => new Set(ledgerItems.map((i) => i.slug)), [ledgerItems]);
  const existingSeries = useMemo(
    () => [...new Set(ledgerItems.map((i) => i.series?.trim() ?? "").filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN")),
    [ledgerItems],
  );
  const blocker = useBlocker(({ currentLocation, nextLocation }) => isDirty && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => { if (isDirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const patchDoc = (patch: Parameters<typeof updateDocFrontmatter>[1]) => {
    setDraft((prev) => updateDocFrontmatter(prev, patch)); setStatusMessage(null); setPublishedReleaseId(null);
  };
  const handleSeriesMutated = (series: string, seriesOrder: number | null) => {
    setDraft((prev) => updateDocFrontmatter(prev, { series, seriesOrder }));
    if (!isDirty) setSavedRaw((prev) => updateDocFrontmatter(prev, { series, seriesOrder }));
  };

  const performSave = async (overrideHash?: string, rawOverride?: string): Promise<boolean> => {
    const baseRaw = rawOverride ?? draft;
    const nextRaw = rawOverride || rawYamlMode || !parsed.hasFrontmatter ? baseRaw : applySystemMetadata(baseRaw, item.slug);
    setErrorMessage(null); setStatusMessage(null);
    if (item.type === "project") {
      const fm = nextRaw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      const st = fm.match(/^status:\s*(.*)$/m);
      if (st && !st[1].trim()) { setErrorMessage("项目字段校验失败：status 不能为空"); return false; }
    }
    const t0 = Date.now();
    try {
      const updated = await saveMutation.mutateAsync({ slug: item.slug, raw: nextRaw, expectedHash: overrideHash ?? (baseHash || null) });
      setSavedRaw(updated.raw); setDraft(updated.raw); setBaseHash(updated.hash || ""); setConflict(null); setStatusMessage("已保存");
      trackAdminUiEvent("editor.save_completed", { durationMs: Date.now() - t0, conflict: false });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 409) {
        trackAdminUiEvent("editor.save_completed", { durationMs: Date.now() - t0, conflict: true });
        try { const latest = await fetchContentDetail(item.slug); setConflict({ remoteRaw: latest.raw, remoteHash: latest.hash || "" }); }
        catch { setErrorMessage("文件已被外部更新，请刷新后再试"); }
        return false;
      }
      setErrorMessage(err instanceof Error ? err.message : "保存失败"); return false;
    }
  };

  const dispatchPublish = async (milestoneNote?: string) => {
    trackAdminUiEvent("publish.flow_started", { slug: item.slug, dirty: isDirty });
    if (parsed.visibility === "private") {
      setErrorMessage("当前为私密文章，请先在更多操作中转为公开");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" }); return;
    }
    setPublishing(true); setErrorMessage(null);
    const t0 = Date.now();
    try {
      const promoted = promoteDraftForPublish(draft, item.slug, undefined, undefined, { bumpUpdated: Boolean(milestoneNote) });
      if (promoted.changed || isDirty) {
        const ok = await performSave(undefined, promoted.raw);
        if (!ok) { trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" }); return; }
      }
      const prepared = await prepareMutation.mutateAsync({
        slug: item.slug,
        requestKey: `pub-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        ...(milestoneNote ? { versionNote: milestoneNote, createVersionTag: true } : {}),
      });
      if (prepared.stage === "PREPARED") {
        await triggerMutation.mutateAsync({ slug: item.slug, releaseId: prepared.id });
        setStatusMessage("已推送，等待线上确证…");
      } else setStatusMessage("发布单进行中，等待线上确证…");
      setPublishedReleaseId(prepared.id);
      trackAdminUiEvent("publish.flow_completed", { slug: item.slug, durationMs: Date.now() - t0 });
      void latestRelease.refetch(); void versionQuery.refetch(); void historyQuery.refetch();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发布失败");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
    } finally { setPublishing(false); }
  };

  const shortcutRef = useRef({ save: () => {}, publish: () => {} });
  shortcutRef.current = {
    save: () => { if (isDirty && !saveMutation.isPending) void performSave(); },
    publish: () => { if (!isReleaseInFlight && !publishing) void dispatchPublish(); },
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); shortcutRef.current.save(); }
      else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") { e.preventDefault(); shortcutRef.current.publish(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(buildSocialCopyText({ title: displayTitle, slug: item.slug, summary: extractSummaryFromRaw(draft) }));
      setCopiedShare(true); setStatusMessage("已复制分享文案");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => { copyTimerRef.current = null; setCopiedShare(false); }, COPY_FEEDBACK_MS);
      void recordShareMutation.mutateAsync({ channel: "copy", angle: "overview" }).catch(() => undefined);
    } catch { setErrorMessage("复制失败，请手动复制链接"); }
  };

  const runAction = async (fallback: string, fn: () => Promise<void>) => {
    setErrorMessage(null);
    try { await fn(); } catch (err) { setErrorMessage(err instanceof Error ? err.message : fallback); }
  };

  const handleCheckRelease = () => release && runAction("核对发布状态失败", async () => {
    setStatusMessage(null);
    if (stage === "UNKNOWN") setStatusMessage((await reconcileMutation.mutateAsync(release.id)).details);
    else {
      const res = await verifyMutation.mutateAsync(release.id);
      setStatusMessage(res.verified ? "线上版本已确证发布" : `线上暂未检测到该版本（${res.reason ?? "待部署或已被新提交覆盖"}）`);
    }
    void latestRelease.refetch(); void versionQuery.refetch(); void historyQuery.refetch();
  });

  const handleCancelRelease = () => release && runAction("取消发布单失败", async () => {
    setStatusMessage(null); setStatusMessage((await cancelMutation.mutateAsync(release.id)).message); void latestRelease.refetch();
  });

  const handleExportMarkdown = () => runAction("导出失败", async () => {
    const res = await exportAdminContent(item.slug);
    if ("raw" in res) { downloadTextFile(`${res.slug}${res.ext || ".md"}`, res.raw, "text/markdown;charset=utf-8"); setStatusMessage("已导出 Markdown 文件"); }
  });

  const handleDiscardDraft = () => runAction("恢复线上版本失败", async () => {
    const res = await deleteMutation.mutateAsync({ slug: item.slug, mode: "discard-draft" });
    const fresh = await fetchContentDetail(item.slug);
    setDraft(fresh.raw); setSavedRaw(fresh.raw); setBaseHash(fresh.hash || "");
    setPublishedReleaseId(null); setStatusMessage(res.message); void versionQuery.refetch();
  });

  const handleDelete = () => runAction("删除失败", async () => {
    try { navigate(R.content, { replace: true, state: { notice: (await deleteMutation.mutateAsync({ slug: item.slug })).message } }); }
    finally { setDeleteOpen(false); }
  });

  const showPublishedConfirm = Boolean(publishedReleaseId && release?.id === publishedReleaseId && stage === "PUBLISHED") && !isDirty && !isGitBusy;
  const strip = resolveReleaseStripView({
    errorMessage, statusMessage, stage, errorCode: release?.errorCode, isDirty, isGitBusy, verifyingFresh, isStaleVerifying, showPublishedConfirm, elapsedSec,
  });

  return (
    <>
      <ContentEditorHeader
        slug={item.slug} displayTitle={displayTitle} visibility={parsed.visibility} versionCount={versionCount}
        isDirty={isDirty} isLive={isLive} isTrackedOnSite={isTrackedOnSite} isReleaseInFlight={isReleaseInFlight}
        isStaleVerifying={isStaleVerifying} elapsedSec={elapsedSec} publishing={publishing}
        savingPending={saveMutation.isPending} deletePending={deleteMutation.isPending}
        reconcileOrVerifyPending={reconcileMutation.isPending || verifyMutation.isPending} cancelPending={cancelMutation.isPending}
        copiedShare={copiedShare} rawYamlMode={rawYamlMode} showPublishedConfirm={showPublishedConfirm}
        stage={stage} hasRelease={Boolean(release)} strip={strip} conflict={conflict} draft={draft}
        onSave={() => void performSave()} onPublish={(note) => void dispatchPublish(note)} onCopyShare={() => void handleCopyShare()}
        onShareX={() => void recordShareMutation.mutateAsync({ channel: "x", angle: "overview" }).catch(() => undefined)}
        onOpenHistory={() => { setHistoryOpen(true); trackAdminUiEvent("drawer.opened", { section: "history" }); }}
        onTogglePrivacy={() => { setDraft((p) => togglePrivacyMode(p)); setStatusMessage(null); setPublishedReleaseId(null); }}
        onToggleRawMode={() => setRawYamlMode((v) => !v)} onExportMarkdown={() => void handleExportMarkdown()}
        onDiscardDraft={() => void handleDiscardDraft()} onOpenDelete={() => setDeleteOpen(true)}
        onCheckRelease={() => void handleCheckRelease()} onCancelRelease={() => void handleCancelRelease()}
        onResolveConflictMine={(remoteHash) => void performSave(remoteHash)}
        onResolveConflictRemote={() => {
          if (!conflict) return;
          setDraft(conflict.remoteRaw); setSavedRaw(conflict.remoteRaw); setBaseHash(conflict.remoteHash);
          setConflict(null); setStatusMessage("已采用远端最新版本");
        }}
      />

      {rawYamlMode || !parsed.hasFrontmatter ? (
        <div className="editor-sheet">
          {rawYamlMode ? <div className="editor-raw-banner"><span className="muted">源码</span><button type="button" className="btn btn-ghost" onClick={() => setRawYamlMode(false)}>返回</button></div> : null}
          <textarea aria-label={rawYamlMode ? "原始 Markdown 源码" : "文章正文"} className="editor-canvas" value={draft} onChange={(e) => { setDraft(sanitizeMarkdownBody(e.target.value)); setStatusMessage(null); setPublishedReleaseId(null); }} />
        </div>
      ) : (
        <div style={{ position: "relative" }}>
          <div className="editor-sheet">
            <input ref={titleInputRef} type="text" aria-label="文章标题" className="editor-title-input" placeholder="标题" value={parsed.title} onChange={(e) => patchDoc({ title: e.target.value })} />
            <div className="editor-meta-strip">
              <select className="meta-pill-select" aria-label="公开栏目" value={currentPlacement} onChange={(e) => patchDoc(frontmatterForPlacement(e.target.value as ContentPlacementId, { type: parsed.type, hall: parsed.hall }))}>
                {CONTENT_PLACEMENTS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <SeriesPopover
                currentSlug={item.slug} currentTitle={displayTitle} currentSeries={parsed.series} currentOrder={parsed.seriesOrder}
                parsedType={parsed.type} parsedHall={parsed.hall} parsedDomain={parsed.domain}
                ledgerItems={ledgerItems} existingSeries={existingSeries} existingSlugs={existingSlugs}
                onCommitSeries={(series, seriesOrder) => patchDoc({ series, seriesOrder })} onSeriesMutated={handleSeriesMutated} onStatus={setStatusMessage}
              />
            </div>
            <LiveMarkdownEditor
              ref={editorRef} value={parsed.body} onChange={(body) => patchDoc({ body })} placeholder="正文…"
              onCursorActivity={setCursorState} onSuggestKeyDown={(e) => suggestKeyHandlerRef.current?.(e) ?? false}
            />
          </div>
          <WikiLinkSuggest
            cursor={cursorState.cursor} coords={cursorState.coords} body={parsed.body} currentSlug={item.slug}
            items={ledgerItems} bindKeyHandler={bindKeyHandler}
            onSelect={(from, to, linkText, nextCursor) => editorRef.current?.replaceRange(from, to, linkText, nextCursor)}
          />
        </div>
      )}

      <details className="editor-footer-graph">
        <summary><Network size={14} aria-hidden="true" /><span>脉络</span></summary>
        <div className="editor-footer-graph-body"><ContentGraphDrawer slug={item.slug} body={parsed.body} items={ledgerItems} onClose={() => {}} /></div>
      </details>

      <Dialog open={deleteOpen} title={isTrackedOnSite ? "确认删除并下架？" : "确认删除草稿？"} onClose={() => setDeleteOpen(false)}>
        <p style={{ margin: 0 }}>
          {isTrackedOnSite
            ? `将删除 ${item.slug} 并触发网站下架（历史版本保留）。`
            : `将删除本地草稿 ${item.slug}，未保存修改无法找回。`}
        </p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={() => setDeleteOpen(false)}>取消</button>
          <button type="button" className="btn btn-danger" disabled={deleteMutation.isPending} onClick={() => void handleDelete()}>
            {deleteMutation.isPending ? "处理中…" : isTrackedOnSite ? "确认删除并下架" : "确认删除"}
          </button>
        </div>
      </Dialog>

      <Dialog open={blocker.state === "blocked"} title="有未保存的改动" dismissible={false} onClose={() => blocker.reset?.()}>
        <p style={{ margin: 0 }}>离开当前页面将丢失刚写的内容。</p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={() => blocker.proceed?.()}>放弃并离开</button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => blocker.reset?.()}>留下继续编辑</button>
        </div>
      </Dialog>

      <Dialog open={historyOpen} variant="drawer" title="版本历史" onClose={() => setHistoryOpen(false)}>
        <ContentHistoryPanel slug={item.slug} onRestore={(raw, v) => { setDraft(raw); setHistoryOpen(false); setStatusMessage(`已载入 v${v} 为草稿`); }} />
      </Dialog>
    </>
  );
}
