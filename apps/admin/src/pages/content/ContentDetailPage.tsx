import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, Check, Code2, Copy, Download, ExternalLink, History, MoreHorizontal, Network, RefreshCw, RotateCcw, Save, Share2, SlidersHorizontal, Trash2, UploadCloud,
} from "lucide-react";
import type { ContentVisibility, OpsContentDetail } from "@walker/shared";
import { buildSocialCopyText, buildXShareIntentUrl, extractSummaryFromRaw, getPublicPostUrl, isValidContentSlug } from "@walker/shared";
import { ApiError } from "../../api/http";
import {
  downloadTextFile, exportAdminContent, fetchContentDetail, useCancelContentRelease, useContent, useContentDetail,
  useContentVersion, useContentVersionHistory, useDeleteContent, useLatestContentRelease, usePrepareContentRelease, useReconcileContentRelease,
  useRecordSocialShare, useSaveContent, useTriggerContentRelease, useVerifyContentRelease,
} from "../../api/queries";
import { trackAdminUiEvent } from "../../api/telemetry";
import { MarkdownPreview } from "../../components/MarkdownPreview";
import { SlideDrawer } from "../../components/SlideDrawer";
import { ErrorState, LoadingState } from "../../components/States";
import { DEFAULT_CONTENT_TYPES } from "../../shared/content-types";
import {
  type AiUseLevel, buildContinuationDraft, computeNextSeriesOrder, parseDocFrontmatter, promoteDraftForPublish, sanitizeMarkdownBody, updateDocFrontmatter,
} from "../../shared/frontmatter";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import { ContentDetailDialogs } from "./ContentDetailDialogs";
import { ContentGraphDrawer } from "./ContentGraphDrawer";
import { ContentHistoryPanel } from "./ContentHistoryPanel";
import { WikiLinkSuggest } from "./WikiLinkSuggest";

type DrawerSection = "meta" | "graph" | "history" | "share" | "delete";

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
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [rawYamlMode, setRawYamlMode] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [versionNote, setVersionNote] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSection, setDrawerSection] = useState<DrawerSection>("meta");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [conflict, setConflict] = useState<{ remoteRaw: string; remoteHash: string } | null>(null);
  const [publishedReleaseId, setPublishedReleaseId] = useState<string | null>(null);
  const [continueOpen, setContinueOpen] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  const seriesListId = useId();
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const parsed = useMemo(() => parseDocFrontmatter(draft), [draft]);
  const [tagsInput, setTagsInput] = useState(() => parseDocFrontmatter(item.raw).tags.join(", "));
  const displayTitle = parsed.title || item.title;

  // 仅真正提交中（COMMITTING/PUSHED）或 10 分钟内的新 VERIFYING 或本次发布单等待终态才轮询；超时旧 VERIFYING 绝不锁死
  const [pollActive, setPollActive] = useState(false);
  const contentQuery = useContent();
  const latestRelease = useLatestContentRelease(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const versionQuery = useContentVersion(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const historyQuery = useContentVersionHistory(item.slug);

  const release = latestRelease.data;
  const stage = release?.stage;
  const isGitBusy = stage === "COMMITTING" || stage === "PUSHED";
  const verifyingFresh =
    stage === "VERIFYING" &&
    Boolean(release?.updatedAt) &&
    Date.now() - Date.parse(release!.updatedAt) < VERIFYING_FRESH_WINDOW_MS;
  const isStaleVerifying = stage === "VERIFYING" && !verifyingFresh;
  const trackingNewRelease = Boolean(
    publishedReleaseId && (release?.id !== publishedReleaseId || (stage !== "PUBLISHED" && stage !== "FAILED")),
  );

  useEffect(() => {
    setPollActive(isGitBusy || verifyingFresh || trackingNewRelease);
  }, [isGitBusy, verifyingFresh, trackingNewRelease]);

  const isDirty = draft !== savedRaw;
  const curPub = versionQuery.data?.currentPublicHash ?? null;
  const isTrackedOnSite = Boolean(versionQuery.data?.publishedHash || versionQuery.data?.indexedHash);
  const isLive = Boolean(curPub && (versionQuery.data?.publishedHash === curPub || versionQuery.data?.indexedHash === curPub)) && !isDirty && !isGitBusy;
  const versionCount = historyQuery.data?.versions?.length ?? 0;
  const unchangedPublished = isLive && !isDirty && versionCount > 0;
  const ledgerItems = contentQuery.data?.data ?? [];
  const existingSlugs = useMemo(() => new Set(ledgerItems.map((i) => i.slug)), [ledgerItems]);
  const existingSeries = useMemo(
    () => [...new Set(ledgerItems.map((i) => i.series?.trim() ?? "").filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN")),
    [ledgerItems],
  );
  const computeNextOrder = (seriesName: string) =>
    computeNextSeriesOrder(ledgerItems, seriesName, { slug: item.slug, series: parsed.series, seriesOrder: parsed.seriesOrder });
  const computeSelfOrder = (seriesName: string) =>
    computeNextSeriesOrder(ledgerItems, seriesName, { slug: item.slug }, true);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => isDirty && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => { if (isDirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const patchDoc = (patch: Parameters<typeof updateDocFrontmatter>[1]) => {
    setDraft((prev) => updateDocFrontmatter(prev, patch));
    setStatusMessage(null);
    setPublishedReleaseId(null);
  };

  const performSave = async (overrideHash?: string, rawOverride?: string): Promise<boolean> => {
    const nextRaw = rawOverride ?? draft;
    setErrorMessage(null); setStatusMessage(null);
    if (item.type === "project") {
      const fm = nextRaw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      const st = fm.match(/^status:\s*(.*)$/m);
      if (st && !st[1].trim()) { setErrorMessage("项目字段校验失败：status 不能为空"); return false; }
    }
    const t0 = Date.now();
    try {
      const updated = await saveMutation.mutateAsync({ slug: item.slug, raw: nextRaw, expectedHash: overrideHash ?? (baseHash || null) });
      setSavedRaw(updated.raw); setDraft(updated.raw);
      setTagsInput(parseDocFrontmatter(updated.raw).tags.join(", "));
      setBaseHash(updated.hash || ""); setConflict(null); setStatusMessage("已保存");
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

  const openPublish = () => {
    setErrorMessage(null); setPublishOpen(true);
    trackAdminUiEvent("publish.flow_started", { slug: item.slug, dirty: isDirty });
  };

  // 全局快捷键仅挂载一次，通过 ref 读取最新状态避免每次按键重绑
  const shortcutRef = useRef({ save: () => {}, publish: () => {} });
  shortcutRef.current = {
    save: () => { if (isDirty && !saveMutation.isPending) void performSave(); },
    publish: () => { if (!isGitBusy && !publishing) openPublish(); },
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); shortcutRef.current.save(); }
      else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") { e.preventDefault(); shortcutRef.current.publish(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleOneClickPublish = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = versionNote.trim();
    if (!note) return setErrorMessage("请填写一句公开变更说明");
    if (parsed.visibility === "private") return setErrorMessage("当前为私密文章，请先点击「转为公开」");
    setPublishing(true); setErrorMessage(null);
    const t0 = Date.now();
    try {
      const promoted = promoteDraftForPublish(draft, item.slug);
      if (promoted.changed || isDirty) {
        const ok = await performSave(undefined, promoted.raw);
        if (!ok) { setPublishOpen(false); trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" }); return; }
      }
      const prepared = await prepareMutation.mutateAsync({
        slug: item.slug, versionNote: note, requestKey: `pub-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      });
      await triggerMutation.mutateAsync({ slug: item.slug, releaseId: prepared.id });
      setPublishOpen(false); setVersionNote(""); setPublishedReleaseId(prepared.id);
      setStatusMessage("已推送到 GitHub，正在自动等待线上确证…");
      trackAdminUiEvent("publish.flow_completed", { slug: item.slug, durationMs: Date.now() - t0 });
      void latestRelease.refetch(); void versionQuery.refetch();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发布失败");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
    } finally { setPublishing(false); }
  };

  const openDrawer = (section: DrawerSection) => {
    if (section === "meta") setTagsInput(parsed.tags.join(", "));
    setDrawerSection(section); setDrawerOpen(true);
    trackAdminUiEvent("drawer.opened", { section });
  };

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(buildSocialCopyText({ title: displayTitle, slug: item.slug, summary: extractSummaryFromRaw(draft) }));
      setCopiedShare(true);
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
      setStatusMessage(res.verified ? "线上版本已确证发布" : `线上暂未检测到该版本（${res.reason ?? "待部署或已被新提交覆盖"}），可直接重新发布`);
    }
    void latestRelease.refetch(); void versionQuery.refetch();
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
    setTagsInput(parseDocFrontmatter(fresh.raw).tags.join(", "));
    setPublishedReleaseId(null); setDrawerOpen(false); setStatusMessage(res.message); void versionQuery.refetch();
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

  // 按需显现 + 绝不撒谎：严格绑定本次 publishedReleaseId 才确证，平时已发布文章 0 像素占位
  const showPublishedConfirm = Boolean(publishedReleaseId && release?.id === publishedReleaseId && stage === "PUBLISHED") && !isDirty && !isGitBusy;
  const showStrip = Boolean(errorMessage || statusMessage || isGitBusy || verifyingFresh || (!isDirty && (stage === "PREPARED" || isStaleVerifying || stage === "FAILED" || stage === "UNKNOWN")) || showPublishedConfirm);
  const stripTone = errorMessage || stage === "FAILED" ? "err" : stage === "PREPARED" || stage === "UNKNOWN" || isStaleVerifying ? "warn" : showPublishedConfirm ? "ok" : "";
  const stripText = errorMessage ?? statusMessage ?? (
    isGitBusy || verifyingFresh ? `发布进行中（${stage}），后台自动核验中…`
      : stage === "PREPARED" ? "存在未推送的待发布单，可点击重新发布或取消"
        : isStaleVerifying ? "上次发布超时未确证，可点击核对或直接重新发布"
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
          <div className="mode-switch" role="tablist" aria-label="编辑与预览切换">
            <button type="button" role="tab" aria-selected={mode === "edit"} className={mode === "edit" ? "is-active" : ""} onClick={() => setMode("edit")}>编辑</button>
            <button type="button" role="tab" aria-selected={mode === "preview"} className={mode === "preview" ? "is-active" : ""} onClick={() => setMode("preview")}>预览</button>
          </div>
        </div>
        <div className="editor-bar-right">
          {isDirty ? (
            <button type="button" className="btn btn-primary" disabled={saveMutation.isPending} onClick={() => void performSave()}>
              <Save size={14} aria-hidden="true" />{saveMutation.isPending ? "保存中…" : "保存"}
            </button>
          ) : null}
          <button type="button" className={isDirty || isLive ? "btn" : "btn btn-primary"} disabled={isGitBusy || publishing} onClick={openPublish}>
            <UploadCloud size={14} aria-hidden="true" />{isGitBusy || publishing ? "发布中…" : isLive || isStaleVerifying ? "重新发布" : "发布"}
          </button>
          <button type="button" className="icon-btn" aria-label="更多操作" title="元信息 · 脉络 · 历史 · 宣发 · 删除" onClick={() => openDrawer("meta")}><MoreHorizontal size={17} aria-hidden="true" /></button>
        </div>
      </div>

      {showStrip ? (
        <div className={`release-strip ${stripTone}`.trim()} role="status">
          <span>{stripText}</span>
          <div className="action-row">
            {showPublishedConfirm ? (
              <>
                <a className="btn btn-ghost" href={getPublicPostUrl(item.slug)} target="_blank" rel="noreferrer"><ExternalLink size={13} /> 打开文章</a>
                <button type="button" className="btn btn-ghost" onClick={() => void handleCopyShare()}>{copiedShare ? <Check size={13} /> : <Copy size={13} />}{copiedShare ? "已复制" : "复制推文"}</button>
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
              <button type="button" className="btn" onClick={() => {
                setDraft(conflict.remoteRaw); setSavedRaw(conflict.remoteRaw);
                setTagsInput(parseDocFrontmatter(conflict.remoteRaw).tags.join(", "));
                setBaseHash(conflict.remoteHash); setConflict(null); setStatusMessage("已采用远端最新版本");
              }}>采用远端版本</button>
            </div>
          </div>
          <div className="conflict-grid">
            <div><strong className="muted">我的编辑</strong><pre>{draft}</pre></div>
            <div><strong className="muted">远端最新</strong><pre>{conflict.remoteRaw}</pre></div>
          </div>
        </section>
      ) : null}

      {mode === "edit" ? (
        rawYamlMode || !parsed.hasFrontmatter ? (
          <div className="editor-sheet">
            {rawYamlMode ? (
              <div className="editor-raw-banner">
                <span className="muted">正在编辑原始 YAML + Markdown 源码</span>
                <button type="button" className="btn btn-ghost" onClick={() => { setTagsInput(parsed.tags.join(", ")); setRawYamlMode(false); }}>返回纯净画布</button>
              </div>
            ) : null}
            <textarea aria-label={rawYamlMode ? "原始 Markdown 源码" : "文章正文"} className="editor-canvas" value={draft} onChange={(e) => { setDraft(sanitizeMarkdownBody(e.target.value)); setStatusMessage(null); setPublishedReleaseId(null); }} />
          </div>
        ) : (
          <div style={{ position: "relative" }}>
            <div className="editor-sheet">
              <input type="text" aria-label="文章标题" className="editor-title-input" placeholder="无标题文章" value={parsed.title} onChange={(e) => patchDoc({ title: e.target.value })} />
              <textarea ref={bodyRef} aria-label="文章正文" className="editor-canvas editor-canvas-body" placeholder="开始写作 Markdown 正文…（输入 [[ 插入双链）" value={parsed.body} onChange={(e) => patchDoc({ body: e.target.value })} />
            </div>
            <WikiLinkSuggest textareaRef={bodyRef} body={parsed.body} currentSlug={item.slug} items={ledgerItems} onSelect={(nextBody, cursor) => {
              patchDoc({ body: nextBody });
              requestAnimationFrame(() => { bodyRef.current?.focus(); bodyRef.current?.setSelectionRange(cursor, cursor); });
            }} />
          </div>
        )
      ) : (
        <div className="editor-preview">
          <h1 className="editor-preview-title">{displayTitle}</h1>
          <MarkdownPreview raw={draft} />
        </div>
      )}

      <ContentDetailDialogs
        slug={item.slug} sourceTitle={displayTitle} publishOpen={publishOpen}
        onClosePublish={() => { setPublishOpen(false); trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "cancel" }); }}
        onSubmitPublish={handleOneClickPublish} visibility={parsed.visibility} published={parsed.published}
        onPromotePublic={() => patchDoc({ visibility: "public" })} versionNote={versionNote} onVersionNoteChange={setVersionNote}
        publishing={publishing} errorMessage={errorMessage} versionCount={versionCount} unchangedPublished={unchangedPublished}
        onOpenContinue={() => { setPublishOpen(false); setContinueError(null); setContinueOpen(true); }}
        continueOpen={continueOpen} onCloseContinue={() => setContinueOpen(false)} onSubmitContinue={handleCreateContinuation}
        existingSeries={existingSeries} existingSlugs={existingSlugs} defaultSeries={parsed.series}
        computeNextOrder={computeNextOrder} continueSaving={saveMutation.isPending} continueError={continueError}
        deleteOpen={deleteOpen} onCloseDelete={() => setDeleteOpen(false)} deletePending={deleteMutation.isPending}
        onConfirmDelete={handleDelete} isTrackedOnSite={isTrackedOnSite} blocker={blocker}
      />

      <SlideDrawer open={drawerOpen} title="文章选项" onClose={() => setDrawerOpen(false)}>
        <div className="chip-row" role="tablist" aria-label="抽屉功能">
          {([["meta", "元信息", SlidersHorizontal], ["graph", "脉络", Network], ["history", "历史", History], ["share", "宣发", Share2], ["delete", "删除", Trash2]] as const).map(([key, label, Icon]) => (
            <button key={key} type="button" className={`chip ${drawerSection === key ? "is-active" : ""}`} onClick={() => openDrawer(key)}>
              <Icon size={12} aria-hidden="true" style={{ marginRight: 4 }} />{label}
            </button>
          ))}
        </div>

        {drawerSection === "meta" ? (
          <div className="stack">
            <label className="field-col">公开摘要<textarea rows={3} value={parsed.summary} onChange={(e) => patchDoc({ summary: e.target.value })} placeholder="一句话概括文章价值" /></label>
            <label className="field-col">文章类型
              <select value={parsed.type} onChange={(e) => patchDoc({ type: e.target.value })}>
                {DEFAULT_CONTENT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </label>
            <label className="field-col">可见性
              <select value={parsed.visibility} onChange={(e) => patchDoc({ visibility: e.target.value as ContentVisibility })}>
                <option value="public">公开 (public)</option>
                <option value="draft">草稿 (draft)</option>
                <option value="private">私密 (private)</option>
              </select>
            </label>
            <label className="field-col">AI 使用许可
              <select value={parsed.aiLevel} onChange={(e) => patchDoc({ aiLevel: e.target.value as AiUseLevel })}>
                <option value="AI-1">AI-1（仅人类阅读 · 不可引）</option>
                <option value="AI-2">AI-2（可读可引用 · 推荐）</option>
                <option value="AI-3">AI-3（可引用与摘要）</option>
                <option value="AI-4">AI-4（完全开放 · 含操作建议）</option>
              </select>
            </label>
            <label className="field-col">所属系列（可选）
              <input type="text" list={seriesListId} value={parsed.series} placeholder="留空则不归入系列" onChange={(e) => {
                const val = e.target.value, trimmed = val.trim();
                const order = !trimmed ? null : existingSeries.includes(trimmed) && parsed.series.trim() !== trimmed ? computeSelfOrder(trimmed) : parsed.seriesOrder ?? computeSelfOrder(trimmed);
                patchDoc({ series: val, seriesOrder: order });
              }} />
              <datalist id={seriesListId}>{existingSeries.map((s) => <option key={s} value={s} />)}</datalist>
            </label>
            <label className="field-col">标签（逗号分隔）
              <input type="text" value={tagsInput} placeholder="例如：架构, 极简" onChange={(e) => { setTagsInput(e.target.value); patchDoc({ tags: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean) }); }} />
            </label>
            <button type="button" className="btn btn-primary" onClick={() => { setDrawerOpen(false); setContinueError(null); setContinueOpen(true); }}>
              <ArrowRight size={14} /> 续写下一篇
            </button>
            <button type="button" className="btn" onClick={() => { setRawYamlMode((v) => !v); setDrawerOpen(false); }}>
              <Code2 size={14} />{rawYamlMode ? "切回纯净写作画布" : "查看 / 编辑原始 YAML 源码"}
            </button>
            <button type="button" className="btn" onClick={() => void handleExportMarkdown()}>
              <Download size={14} /> 导出 Markdown
            </button>
          </div>
        ) : drawerSection === "graph" ? (
          <ContentGraphDrawer slug={item.slug} body={parsed.body} items={ledgerItems} onClose={() => setDrawerOpen(false)} />
        ) : drawerSection === "history" ? (
          <ContentHistoryPanel slug={item.slug} onRestore={(raw, v) => { setDraft(raw); setTagsInput(parseDocFrontmatter(raw).tags.join(", ")); setDrawerOpen(false); setStatusMessage(`已载入 v${v} 内容为草稿，保存并发布后成为新版本`); }} />
        ) : drawerSection === "share" ? (
          <div className="stack">
            <pre className="panel mono" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{buildSocialCopyText({ title: displayTitle, slug: item.slug, summary: extractSummaryFromRaw(draft) })}</pre>
            <div className="action-row">
              <button type="button" className="btn btn-primary" onClick={() => void handleCopyShare()}>{copiedShare ? <Check size={14} /> : <Copy size={14} />}{copiedShare ? "已复制文案" : "复制全文案"}</button>
              <a className="btn" href={buildXShareIntentUrl({ title: displayTitle, slug: item.slug })} target="_blank" rel="noreferrer" onClick={() => void recordShareMutation.mutateAsync({ channel: "x", angle: "overview" }).catch(() => undefined)}><ExternalLink size={14} /> 去 X 发帖</a>
            </div>
          </div>
        ) : (
          <div className="stack">
            {isTrackedOnSite && (isDirty || !isLive) ? (
              <button type="button" className="btn" disabled={deleteMutation.isPending} onClick={() => void handleDiscardDraft()}>
                <RotateCcw size={14} /> 放弃本地修改（恢复线上版）
              </button>
            ) : null}
            <p className="muted">
              {isTrackedOnSite
                ? `本文已同步至 GitHub：删除将同时移除 GitHub 上的 content/log/${item.slug} 并触发网站下架（公开演进历史仍保留）。`
                : `删除将移除本地未发布草稿 content/log/${item.slug}。`}
            </p>
            <button type="button" className="btn btn-danger" onClick={() => { setDrawerOpen(false); setDeleteOpen(true); }}>
              <Trash2 size={14} /> {isTrackedOnSite ? "删除并下架文章" : "删除草稿"}
            </button>
          </div>
        )}
      </SlideDrawer>
    </>
  );
}
