import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, BookmarkPlus, Check, Code2, Copy, Download, ExternalLink, Eye, EyeOff,
  History, Network, RefreshCw, RotateCcw, Save, SlidersHorizontal, Trash2, UploadCloud,
} from "lucide-react";
import type { OpsContentDetail } from "@walker/shared";
import { buildSocialCopyText, buildXShareIntentUrl, extractSummaryFromRaw, getPublicPostUrl, isValidContentSlug } from "@walker/shared";
import { ApiError } from "../../api/http";
import {
  downloadTextFile, exportAdminContent, fetchContentDetail, useCancelContentRelease, useContent, useContentDetail,
  useContentVersion, useContentVersionHistory, useDeleteContent, useLatestContentRelease, usePrepareContentRelease, useReconcileContentRelease,
  useRecordSocialShare, useSaveContent, useTriggerContentRelease, useVerifyContentRelease,
} from "../../api/queries";
import { trackAdminUiEvent } from "../../api/telemetry";
import { SlideDrawer } from "../../components/SlideDrawer";
import { ErrorState, LoadingState } from "../../components/States";
import {
  applySystemMetadata, buildContinuationDraft, computeNextSeriesOrder, parseDocFrontmatter,
  promoteDraftForPublish, sanitizeMarkdownBody, togglePrivacyMode, updateDocFrontmatter,
} from "../../shared/frontmatter";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import { ContentDetailDialogs } from "./ContentDetailDialogs";
import { ContentGraphDrawer } from "./ContentGraphDrawer";
import { ContentHistoryPanel } from "./ContentHistoryPanel";
import { LiveMarkdownEditor, type LiveMarkdownEditorHandle } from "./LiveMarkdownEditor";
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
  const [tagOpen, setTagOpen] = useState(false);
  const [versionNote, setVersionNote] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [conflict, setConflict] = useState<{ remoteRaw: string; remoteHash: string } | null>(null);
  const [publishedReleaseId, setPublishedReleaseId] = useState<string | null>(null);
  const [continueOpen, setContinueOpen] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  const [cursorState, setCursorState] = useState<{ cursor: number; coords: { top: number; left: number } | null }>({ cursor: 0, coords: null });
  const editorRef = useRef<LiveMarkdownEditorHandle>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const suggestKeyHandlerRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const bindKeyHandler = useCallback((fn: (e: KeyboardEvent) => boolean) => { suggestKeyHandlerRef.current = fn; }, []);

  const parsed = useMemo(() => parseDocFrontmatter(draft), [draft]);
  const displayTitle = parsed.title || item.title;

  const [pollActive, setPollActive] = useState(false);
  const contentQuery = useContent();
  const latestRelease = useLatestContentRelease(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const versionQuery = useContentVersion(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const historyQuery = useContentVersionHistory(item.slug);

  const release = latestRelease.data;
  const stage = release?.stage;
  const isGitBusy = stage === "COMMITTING" || stage === "PUSHED";
  const verifyingFresh = stage === "VERIFYING" && Boolean(release?.updatedAt) && Date.now() - Date.parse(release!.updatedAt) < VERIFYING_FRESH_WINDOW_MS;
  const isStaleVerifying = stage === "VERIFYING" && !verifyingFresh;
  const trackingNewRelease = Boolean(publishedReleaseId && (release?.id !== publishedReleaseId || (stage !== "PUBLISHED" && stage !== "FAILED")));

  useEffect(() => { setPollActive(isGitBusy || verifyingFresh || trackingNewRelease); }, [isGitBusy, verifyingFresh, trackingNewRelease]);

  const isDirty = draft !== savedRaw;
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
  const computeNextOrder = (seriesName: string) =>
    computeNextSeriesOrder(ledgerItems, seriesName, { slug: item.slug, series: parsed.series, seriesOrder: parsed.seriesOrder });
  const blocker = useBlocker(({ currentLocation, nextLocation }) => isDirty && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => { if (isDirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const closeMenu = () => { if (menuRef.current) menuRef.current.open = false; };
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.open && !menuRef.current.contains(e.target as Node)) closeMenu();
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") closeMenu(); };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("pointerdown", onPointerDown); window.removeEventListener("keydown", onEsc); };
  }, []);

  const patchDoc = (patch: Parameters<typeof updateDocFrontmatter>[1]) => {
    setDraft((prev) => updateDocFrontmatter(prev, patch));
    setStatusMessage(null);
    setPublishedReleaseId(null);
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
        try {
          const latest = await fetchContentDetail(item.slug);
          setConflict({ remoteRaw: latest.raw, remoteHash: latest.hash || "" });
        } catch { setErrorMessage("文件已被外部更新，请刷新后再试"); }
        return false;
      }
      setErrorMessage(err instanceof Error ? err.message : "保存失败");
      return false;
    }
  };

  const dispatchPublish = async (milestoneNote?: string) => {
    trackAdminUiEvent("publish.flow_started", { slug: item.slug, dirty: isDirty });
    if (parsed.visibility === "private") {
      setErrorMessage("当前为私密文章，请先在「选项」中转为公开草稿");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
      return;
    }
    setPublishing(true); setErrorMessage(null);
    const t0 = Date.now();
    try {
      const promoted = promoteDraftForPublish(draft, item.slug);
      if (promoted.changed || isDirty) {
        const ok = await performSave(undefined, promoted.raw);
        if (!ok) { setTagOpen(false); trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" }); return; }
      }
      const prepared = await prepareMutation.mutateAsync({
        slug: item.slug,
        requestKey: `pub-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        ...(milestoneNote ? { versionNote: milestoneNote, createVersionTag: true } : {}),
      });
      await triggerMutation.mutateAsync({ slug: item.slug, releaseId: prepared.id });
      setTagOpen(false); setVersionNote(""); setPublishedReleaseId(prepared.id);
      setStatusMessage("已推送到 GitHub，正在自动等待线上确证…");
      trackAdminUiEvent("publish.flow_completed", { slug: item.slug, durationMs: Date.now() - t0 });
      void latestRelease.refetch(); void versionQuery.refetch(); void historyQuery.refetch();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发布失败");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
    } finally { setPublishing(false); }
  };

  const handleTagPublish = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = versionNote.trim();
    if (!note) return setErrorMessage("请填写里程碑版本说明");
    await dispatchPublish(note);
  };

  const shortcutRef = useRef({ save: () => {}, publish: () => {} });
  shortcutRef.current = {
    save: () => { if (isDirty && !saveMutation.isPending) void performSave(); },
    publish: () => { if (!isGitBusy && !publishing) void dispatchPublish(); },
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
      setStatusMessage(res.verified ? "线上版本已确证发布" : `线上暂未检测到该版本（${res.reason ?? "待部署或已被新提交覆盖"}），可直接重新上线`);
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

  const handleCreateContinuation = async ({ title, slug, series }: { title: string; slug: string; series: string }) => {
    const cleanTitle = title.trim(), cleanSlug = slug.trim().toLowerCase();
    if (!cleanTitle) return setContinueError("请填写标题");
    if (!isValidContentSlug(cleanSlug)) return setContinueError("Slug 仅支持小写字母、数字和连字符");
    if (existingSlugs.has(cleanSlug)) return setContinueError(`Slug「${cleanSlug}」已存在，请更换`);
    setContinueError(null);
    const cleanSeries = series.trim();
    const raw = buildContinuationDraft({ title: cleanTitle, slug: cleanSlug, sourceSlug: item.slug, sourceTitle: displayTitle, type: parsed.type, hall: parsed.hall, domain: parsed.domain, series: cleanSeries, seriesOrder: cleanSeries ? computeNextOrder(cleanSeries) : null });
    try { await saveMutation.mutateAsync({ slug: cleanSlug, raw, expectedHash: null }); setContinueOpen(false); navigate(R.contentDetail(cleanSlug)); }
    catch (err) { setContinueError(err instanceof Error ? err.message : "创建失败"); }
  };

  const showPublishedConfirm = Boolean(publishedReleaseId && release?.id === publishedReleaseId && stage === "PUBLISHED") && !isDirty && !isGitBusy;
  const showStrip = Boolean(errorMessage || statusMessage || isGitBusy || verifyingFresh || (!isDirty && (stage === "PREPARED" || isStaleVerifying || stage === "FAILED" || stage === "UNKNOWN")) || showPublishedConfirm);
  const stripTone = errorMessage || stage === "FAILED" ? "err" : stage === "PREPARED" || stage === "UNKNOWN" || isStaleVerifying ? "warn" : showPublishedConfirm ? "ok" : "";
  const stripText = errorMessage ?? statusMessage ?? (
    isGitBusy || verifyingFresh ? `发布进行中（${stage}），后台自动核验中…`
      : stage === "PREPARED" ? "存在未推送的待发布单，可直接点击更新或取消"
        : isStaleVerifying ? "上次发布超时未确证，可点击核对或直接重新上线"
          : stage === "UNKNOWN" ? "上次发布结果待核对，请点击核对确认状态"
            : stage === "FAILED" ? `上次发布失败：${release?.errorCode ?? "请重试"}`
              : showPublishedConfirm ? "已在线上确证" : ""
  );

  return (
    <>
      <div className="editor-bar">
        <div className="editor-bar-left">
          <Link to={R.content} className="icon-btn" aria-label="返回文章列表"><ArrowLeft size={16} aria-hidden="true" /><span>文章</span></Link>
          <span className="muted mono">{item.slug}</span>
          {parsed.visibility === "draft" ? <span className="badge amber">草稿</span> : parsed.visibility === "private" ? <span className="badge">私密</span> : null}
          {versionCount > 0 ? (
            <button type="button" className="badge" onClick={() => { setHistoryOpen(true); trackAdminUiEvent("drawer.opened", { section: "history" }); }} title="查看里程碑版本历史">v{versionCount}</button>
          ) : null}
        </div>
        <div className="editor-bar-right">
          {isDirty ? (
            <button type="button" className="btn" disabled={saveMutation.isPending} onClick={() => void performSave()}>
              <Save size={14} aria-hidden="true" />{saveMutation.isPending ? "保存中…" : "保存"}
            </button>
          ) : null}
          <button type="button" className={isLive && !isDirty ? "btn" : "btn btn-primary"} disabled={isGitBusy || publishing} onClick={() => void dispatchPublish()}>
            <UploadCloud size={14} aria-hidden="true" />{isGitBusy || publishing ? "上线中…" : isTrackedOnSite || versionCount > 0 ? "更新上线" : "发布上线"}
          </button>
          <details ref={menuRef} className="editor-menu">
            <summary className="btn"><SlidersHorizontal size={14} aria-hidden="true" />选项</summary>
            <div className="editor-menu-pop" role="menu">
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); void handleCopyShare(); }}>{copiedShare ? <Check size={14} /> : <Copy size={14} />}复制分享文案</button>
              <a className="editor-menu-item" href={buildXShareIntentUrl({ title: displayTitle, slug: item.slug })} target="_blank" rel="noreferrer" onClick={() => { closeMenu(); void recordShareMutation.mutateAsync({ channel: "x", angle: "overview" }).catch(() => undefined); }}><ExternalLink size={14} />去 X 发帖</a>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); setErrorMessage(null); setTagOpen(true); }}><BookmarkPlus size={14} />发新版本 Tag (v{versionCount + 1})</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); setHistoryOpen(true); trackAdminUiEvent("drawer.opened", { section: "history" }); }}><History size={14} />历史版本 ({versionCount})</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); setContinueError(null); setContinueOpen(true); }}><ArrowRight size={14} />续写下一篇</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); setDraft((p) => togglePrivacyMode(p)); setStatusMessage(null); setPublishedReleaseId(null); }}>
                {parsed.visibility === "private" ? <Eye size={14} /> : <EyeOff size={14} />}{parsed.visibility === "private" ? "转为公开草稿" : "设为私密"}
              </button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); setRawYamlMode((v) => !v); }}><Code2 size={14} />{rawYamlMode ? "返回写作画布" : "查看原始源码"}</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); void handleExportMarkdown(); }}><Download size={14} />导出 Markdown</button>
              {isTrackedOnSite && (isDirty || !isLive) ? (
                <button type="button" className="editor-menu-item" disabled={deleteMutation.isPending} onClick={() => { closeMenu(); void handleDiscardDraft(); }}><RotateCcw size={14} />放弃本地修改（恢复线上版）</button>
              ) : null}
              <button type="button" className="editor-menu-item is-danger" onClick={() => { closeMenu(); setDeleteOpen(true); }}><Trash2 size={14} />{isTrackedOnSite ? "删除并下架文章" : "删除草稿"}</button>
            </div>
          </details>
        </div>
      </div>

      {showStrip ? (
        <div className={`release-strip ${stripTone}`.trim()} role="status">
          <span>{stripText}</span>
          <div className="action-row">
            {showPublishedConfirm ? (
              <>
                <a className="btn btn-ghost" href={getPublicPostUrl(item.slug)} target="_blank" rel="noreferrer"><ExternalLink size={13} /> 打开文章</a>
                <button type="button" className="btn btn-ghost" onClick={() => void handleCopyShare()}>{copiedShare ? <Check size={13} /> : <Copy size={13} />}{copiedShare ? "已复制" : "复制分享"}</button>
              </>
            ) : null}
            {release && (stage === "UNKNOWN" || stage === "VERIFYING") ? (
              <button type="button" className="btn" disabled={reconcileMutation.isPending || verifyMutation.isPending} onClick={() => void handleCheckRelease()}><RefreshCw size={13} /> 立即核对</button>
            ) : null}
            {release && (stage === "PREPARED" || stage === "UNKNOWN") ? (
              <button type="button" className="btn btn-ghost" disabled={cancelMutation.isPending} onClick={() => void handleCancelRelease()}>取消发布单</button>
            ) : null}
          </div>
        </div>
      ) : null}

      {conflict ? (
        <section className="panel" role="alert">
          <div className="panel-heading">
            <h2>检测到外部更新冲突</h2>
            <div className="action-row">
              <button type="button" className="btn btn-primary" onClick={() => void performSave(conflict.remoteHash)}>保留我的并覆盖</button>
              <button type="button" className="btn" onClick={() => { setDraft(conflict.remoteRaw); setSavedRaw(conflict.remoteRaw); setBaseHash(conflict.remoteHash); setConflict(null); setStatusMessage("已采用远端最新版本"); }}>采用远端版本</button>
            </div>
          </div>
          <div className="conflict-grid">
            <div><strong className="muted">我的编辑</strong><pre>{draft}</pre></div>
            <div><strong className="muted">远端最新</strong><pre>{conflict.remoteRaw}</pre></div>
          </div>
        </section>
      ) : null}

      {rawYamlMode || !parsed.hasFrontmatter ? (
        <div className="editor-sheet">
          {rawYamlMode ? (
            <div className="editor-raw-banner">
              <span className="muted">正在编辑原始 YAML + Markdown 源码</span>
              <button type="button" className="btn btn-ghost" onClick={() => setRawYamlMode(false)}>返回写作画布</button>
            </div>
          ) : null}
          <textarea aria-label={rawYamlMode ? "原始 Markdown 源码" : "文章正文"} className="editor-canvas" value={draft} onChange={(e) => { setDraft(sanitizeMarkdownBody(e.target.value)); setStatusMessage(null); setPublishedReleaseId(null); }} />
        </div>
      ) : (
        <div style={{ position: "relative" }}>
          <div className="editor-sheet">
            <input type="text" aria-label="文章标题" className="editor-title-input" placeholder="无标题文章" value={parsed.title} onChange={(e) => patchDoc({ title: e.target.value })} />
            <LiveMarkdownEditor
              ref={editorRef}
              value={parsed.body}
              onChange={(body) => patchDoc({ body })}
              placeholder="开始写作 Markdown 正文…（输入 # 写标题，输入 [[ 插入双链，输入 #标签 自动归类）"
              onCursorActivity={setCursorState}
              onSuggestKeyDown={(e) => suggestKeyHandlerRef.current?.(e) ?? false}
            />
          </div>
          <WikiLinkSuggest
            cursor={cursorState.cursor}
            coords={cursorState.coords}
            body={parsed.body}
            currentSlug={item.slug}
            items={ledgerItems}
            bindKeyHandler={bindKeyHandler}
            onSelect={(from, to, linkText, nextCursor) => editorRef.current?.replaceRange(from, to, linkText, nextCursor)}
          />
        </div>
      )}

      <details className="editor-footer-graph">
        <summary><Network size={14} aria-hidden="true" /><span>脉络与双向链接</span></summary>
        <div className="editor-footer-graph-body">
          <ContentGraphDrawer slug={item.slug} body={parsed.body} items={ledgerItems} onClose={() => {}} />
        </div>
      </details>

      <ContentDetailDialogs
        slug={item.slug} sourceTitle={displayTitle} publishOpen={tagOpen}
        onClosePublish={() => { setTagOpen(false); trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "cancel" }); }}
        onSubmitPublish={handleTagPublish} visibility={parsed.visibility} published={parsed.published}
        onPromotePublic={() => setDraft((p) => togglePrivacyMode(p))} versionNote={versionNote} onVersionNoteChange={setVersionNote}
        publishing={publishing} errorMessage={errorMessage} versionCount={versionCount} unchangedPublished={isLive && !isDirty && versionCount > 0}
        onOpenContinue={() => { setTagOpen(false); setContinueError(null); setContinueOpen(true); }}
        continueOpen={continueOpen} onCloseContinue={() => setContinueOpen(false)} onSubmitContinue={handleCreateContinuation}
        existingSeries={existingSeries} existingSlugs={existingSlugs} defaultSeries={parsed.series}
        computeNextOrder={computeNextOrder} continueSaving={saveMutation.isPending} continueError={continueError}
        deleteOpen={deleteOpen} onCloseDelete={() => setDeleteOpen(false)} deletePending={deleteMutation.isPending}
        onConfirmDelete={handleDelete} isTrackedOnSite={isTrackedOnSite} blocker={blocker}
      />

      <SlideDrawer open={historyOpen} title="版本历史" onClose={() => setHistoryOpen(false)}>
        <ContentHistoryPanel slug={item.slug} onRestore={(raw, v) => { setDraft(raw); setHistoryOpen(false); setStatusMessage(`已载入 v${v} 内容为草稿，保存后可点击「更新上线」同步`); }} />
      </SlideDrawer>
    </>
  );
}
