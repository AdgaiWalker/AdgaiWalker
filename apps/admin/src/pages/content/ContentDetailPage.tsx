import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
import { Eye, Network } from "lucide-react";
import {
  CONTENT_PLACEMENTS,
  exportPortableMarkdown,
  frontmatterForPlacement,
  placementOf,
  type ContentPlacementId,
} from "@walker/shared/content";
import { SITE_ORIGIN, type SecondaryLocale } from "@walker/shared/i18n";
import type { OpsContentDetail } from "@walker/shared/ops";
import { useContent, useContentDetail, useContentTranslations } from "../../api/queries";
import { trackAdminUiEvent } from "../../api/telemetry";
import { Dialog } from "../../components/Dialog";
import { ErrorState, LoadingState } from "../../components/States";
import { parseDocFrontmatter, sanitizeMarkdownBody, updateDocFrontmatter } from "../../shared/frontmatter-core";
import { applySystemMetadata } from "../../shared/frontmatter-workflows";
import { useConnectedRivers } from "../../shared/rivers-config";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import type { RiverHandoffDraft } from "../rivers/RiverStudioEmbed";
import { ArticleEditorialPreview } from "./ArticleEditorialPreview";
import { ContentEditorHeader } from "./ContentEditorHeader";
import { ContentGraphDrawer } from "./ContentGraphDrawer";
import { ContentHistoryPanel } from "./ContentHistoryPanel";
import { ContentTranslationEditor } from "./ContentTranslationEditor";
import { EditorMediaStatusBar, MediaPickerButton } from "./EditorMediaStatusBar";
import { GoodloopSyncDialog } from "./GoodloopSyncDialog";
import { LiveMarkdownEditor, type EditorCursorState, type LiveMarkdownEditorHandle } from "./LiveMarkdownEditor";
import { SeriesPopover } from "./SeriesPopover";
import { WikiLinkSuggest } from "./WikiLinkSuggest";
import { useContentDetailActions } from "./useContentDetailActions";
import { useEditorMediaUpload } from "./useEditorMediaUpload";

export function ContentDetailPage() {
  const { slug = "" } = useParams();
  const query = useContentDetail(slug);
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState error={query.error} retry={query.refetch} />;
  return query.data?.data ? <ContentCanvas key={query.data.data.slug} item={query.data.data} /> : null;
}

function ContentCanvas({ item }: { item: OpsContentDetail }) {
  const [draft, setDraft] = useState(item.raw);
  const [savedRaw, setSavedRaw] = useState(item.raw);
  const [baseHash, setBaseHash] = useState(item.hash || "");
  const [rawYamlMode, setRawYamlMode] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [activeLocale, setActiveLocale] = useState<"primary" | SecondaryLocale>("primary");
  const [translationDirty, setTranslationDirty] = useState(false);
  const [cursorState, setCursorState] = useState<EditorCursorState>({ cursor: 0, coords: null });
  const translationsQuery = useContentTranslations(item.slug);
  const enTranslation = translationsQuery.data?.items.find((entry) => entry.locale === "en");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<LiveMarkdownEditorHandle>(null);
  const suggestKeyHandlerRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const bindKeyHandler = useCallback((fn: (e: KeyboardEvent) => boolean) => { suggestKeyHandlerRef.current = fn; }, []);

  const parsed = useMemo(() => parseDocFrontmatter(draft), [draft]);
  const displayTitle = parsed.title || item.title;
  const currentPlacement = placementOf({ type: parsed.type, hall: parsed.hall });
  const applyMeta = useCallback((raw: string) => applySystemMetadata(raw, item.slug), [item.slug]);

  const actions = useContentDetailActions({
    item, draft, savedRaw, baseHash, rawYamlMode, parsed, displayTitle, setDraft, setSavedRaw, setBaseHash,
  });
  actions.bindEnsureSavedForGoodloop(() => (actions.isDirty ? actions.performSave(applyMeta) : Promise.resolve(true)));

  useEffect(() => {
    if (!parsed.title.trim()) titleInputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prevItemHashRef = useRef(item.hash);
  useEffect(() => {
    if (item.hash === prevItemHashRef.current) return;
    prevItemHashRef.current = item.hash;
    if (!actions.isDirty && item.hash) { setDraft(item.raw); setSavedRaw(item.raw); setBaseHash(item.hash); }
  }, [item.raw, item.hash, actions.isDirty]);

  const navigate = useNavigate();
  const [rivers] = useConnectedRivers();
  const goodloopRiver = rivers.find((r) => r.id === "goodloop");
  const useStudioHandoff = goodloopRiver?.mode === "studio";

  const contentQuery = useContent();
  const ledgerItems = contentQuery.data?.data ?? [];
  const existingSlugs = useMemo(() => new Set(ledgerItems.map((i) => i.slug)), [ledgerItems]);
  const existingSeries = useMemo(
    () => [...new Set(ledgerItems.map((i) => i.series?.trim() ?? "").filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN")),
    [ledgerItems],
  );

  const handleHandoffToStudio = useCallback(async () => {
    if (actions.isDirty) {
      const saved = await actions.performSave(applyMeta);
      if (!saved) return;
    }
    const titlesBySlug = new Map(ledgerItems.map((i) => [i.slug, i.title]));
    const publicSlugs = new Set(ledgerItems.filter((i) => i.visibility === "public").map((i) => i.slug));
    const portableMarkdown = exportPortableMarkdown({
      title: displayTitle,
      body: parsed.body,
      siteOrigin: SITE_ORIGIN,
      titlesBySlug,
      publicSlugs,
    });
    const handoffDraft: RiverHandoffDraft = {
      slug: item.slug,
      title: displayTitle,
      portableMarkdown,
      sourcePublic: parsed.visibility === "public",
      lang: "zh-CN",
    };
    navigate(R.goodloop, { state: { handoffDraft } });
  }, [actions, applyMeta, displayTitle, item.slug, ledgerItems, navigate, parsed.body, parsed.visibility]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => (actions.isDirty || translationDirty) && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => { if (actions.isDirty || translationDirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [actions.isDirty, translationDirty]);

  const shortcutRef = useRef({ save: () => {}, publish: () => {}, primaryActive: true });
  shortcutRef.current = {
    primaryActive: activeLocale === "primary",
    save: () => { if (actions.isDirty && !actions.savingPending) void actions.performSave(applyMeta); },
    publish: () => { if (!actions.isReleaseInFlight && !actions.publishing) void actions.dispatchPublish(applyMeta); },
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!shortcutRef.current.primaryActive) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); shortcutRef.current.save(); }
      else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") { e.preventDefault(); shortcutRef.current.publish(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const patchDoc = (patch: Parameters<typeof updateDocFrontmatter>[1]) => {
    setDraft((prev) => updateDocFrontmatter(prev, patch));
    actions.clearTransientFeedback();
  };
  const insertMediaMarkdown = useCallback((snippet: string) => {
    if (editorRef.current) {
      editorRef.current.insertMarkdown(snippet);
      return;
    }
    setDraft((prev) => `${prev.replace(/\s+$/, "")}\n\n${snippet}\n`);
  }, []);
  const mediaUpload = useEditorMediaUpload(insertMediaMarkdown);
  const handleSeriesMutated = (series: string, seriesOrder: number | null) => {
    setDraft((prev) => updateDocFrontmatter(prev, { series, seriesOrder }));
    if (!actions.isDirty) setSavedRaw((prev) => updateDocFrontmatter(prev, { series, seriesOrder }));
  };

  return (
    <>
      {activeLocale === "primary" ? (
        <ContentEditorHeader
          slug={item.slug} displayTitle={displayTitle} visibility={parsed.visibility} versionCount={actions.versionCount}
          isDirty={actions.isDirty} isLive={actions.isLive} isTrackedOnSite={actions.isTrackedOnSite}
          isReleaseInFlight={actions.isReleaseInFlight} isStaleVerifying={actions.isStaleVerifying}
          elapsedSec={actions.elapsedSec} publishing={actions.publishing}
          savingPending={actions.savingPending} deletePending={actions.deletePending}
          reconcileOrVerifyPending={actions.reconcileOrVerifyPending} cancelPending={actions.cancelPending}
          copiedShare={actions.copiedShare} rawYamlMode={rawYamlMode} showPublishedConfirm={actions.showPublishedConfirm}
          stage={actions.stage} hasRelease={Boolean(actions.release)} strip={actions.strip} conflict={actions.conflict} draft={draft}
          goodloop={{
            enabled: useStudioHandoff || actions.goodloop.enabled,
            location: actions.goodloop.location,
            record: actions.goodloop.record,
            inFlight: actions.goodloop.inFlight,
            showLiveConfirm: actions.goodloop.showLiveConfirm,
            reconciling: actions.goodloop.reconciling,
            actionError: actions.goodloop.actionError,
            onOpenDialog: useStudioHandoff ? () => void handleHandoffToStudio() : actions.goodloop.openDialog,
            onReconcile: () => void actions.goodloop.reconcile(),
          }}
          onSave={() => void actions.performSave(applyMeta)} onPublish={(note, opts) => void actions.dispatchPublish(applyMeta, note, opts)}
          onCopyShare={() => void actions.handleCopyShare()} onShareX={actions.onShareX}
          onOpenHistory={() => { setHistoryOpen(true); trackAdminUiEvent("drawer.opened", { section: "history" }); }}
          onTogglePrivacy={actions.togglePrivacy} onToggleRawMode={() => setRawYamlMode((v) => !v)}
          onExportMarkdown={() => void actions.handleExportMarkdown()} onDiscardDraft={() => actions.setDiscardOpen(true)}
          onOpenDelete={() => actions.setDeleteOpen(true)} onCheckRelease={() => void actions.handleCheckRelease()}
          onCancelRelease={() => void actions.handleCancelRelease()} onResolveConflictMine={(remoteHash) => void actions.performSave(applyMeta, remoteHash)}
          onResolveConflictRemote={() => {
            if (!actions.conflict) return;
            setDraft(actions.conflict.remoteRaw); setSavedRaw(actions.conflict.remoteRaw); setBaseHash(actions.conflict.remoteHash);
            actions.setConflict(null); actions.setStatusMessage("已采用远端最新版本");
          }}
        />
      ) : null}

      {activeLocale !== "primary" ? (
        <ContentTranslationEditor
          slug={item.slug}
          locale={activeLocale}
          sourceTitle={displayTitle}
          sourceSummary={parsed.summary}
          sourceBody={parsed.body}
          onBackToPrimary={() => setActiveLocale("primary")}
          onDirtyChange={setTranslationDirty}
        />
      ) : rawYamlMode || !parsed.hasFrontmatter ? (
        <div className="editor-sheet">
          {rawYamlMode ? <div className="editor-raw-banner"><span className="muted">源码</span><button type="button" className="btn btn-ghost" onClick={() => setRawYamlMode(false)}>返回</button></div> : null}
          <textarea aria-label={rawYamlMode ? "原始 Markdown 源码" : "文章正文"} className="editor-canvas" value={draft} onChange={(e) => { setDraft(sanitizeMarkdownBody(e.target.value)); actions.clearTransientFeedback(); }} />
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
                onCommitSeries={(series, seriesOrder) => patchDoc({ series, seriesOrder })} onSeriesMutated={handleSeriesMutated} onStatus={actions.setStatusMessage}
              />
              <MediaPickerButton disabled={mediaUpload.uploading} onSelectFiles={(files) => void mediaUpload.handleFiles(files)} />
              <button
                type="button"
                className="series-pill"
                title="按公开站真实暖纸样式预览当前草稿"
                onClick={() => setPreviewOpen(true)}
              >
                <Eye size={13} aria-hidden="true" />
                <span>预览</span>
              </button>
              <div className="locale-switch locale-switch-inline" role="group" aria-label="编辑语言切换">
                <button type="button" className="locale-switch-btn is-active" aria-pressed="true">
                  中文
                </button>
                <button
                  type="button"
                  className="locale-switch-btn"
                  aria-pressed="false"
                  onClick={() => setActiveLocale("en")}
                >
                  EN
                  {enTranslation?.status === "synced" ? <span className="status-dot live" aria-label="已同步" /> : null}
                  {enTranslation?.status === "stale" ? <span className="status-dot draft" aria-label="待同步" /> : null}
                </button>
              </div>
            </div>
            <EditorMediaStatusBar
              status={mediaUpload.status}
              onCancel={mediaUpload.cancelUpload}
              onDismiss={mediaUpload.clearStatus}
            />
            <LiveMarkdownEditor
              ref={editorRef} value={parsed.body} onChange={(body) => patchDoc({ body })}
              onCursorActivity={setCursorState} onSuggestKeyDown={(e) => suggestKeyHandlerRef.current?.(e) ?? false}
              onMediaFiles={(files) => void mediaUpload.handleFiles(files)}
              onUploadImage={mediaUpload.uploadForMilkdownBlock}
              onUploadPoster={mediaUpload.uploadVideoPoster}
            />
          </div>
          <WikiLinkSuggest
            cursor={cursorState.cursor} text={cursorState.text} basePos={cursorState.basePos} coords={cursorState.coords}
            body={parsed.body} currentSlug={item.slug}
            items={ledgerItems} bindKeyHandler={bindKeyHandler}
            onSelect={(from, to, linkText, nextCursor) => editorRef.current?.replaceRange(from, to, linkText, nextCursor)}
          />
        </div>
      )}

      <details className="editor-footer-graph">
        <summary><Network size={14} aria-hidden="true" /><span>脉络</span></summary>
        <div className="editor-footer-graph-body"><ContentGraphDrawer slug={item.slug} body={parsed.body} items={ledgerItems} onClose={() => {}} /></div>
      </details>

      <Dialog open={actions.discardOpen} title="确认放弃本地未发改动？" onClose={() => actions.setDiscardOpen(false)}>
        <p style={{ margin: 0 }}>将丢弃当前本地草稿并恢复为线上版本，此操作不可撤销。</p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={() => actions.setDiscardOpen(false)}>取消</button>
          <button type="button" className="btn btn-danger" disabled={actions.deletePending} onClick={() => void actions.handleDiscardDraft()}>
            {actions.deletePending ? "处理中…" : "确认还原"}
          </button>
        </div>
      </Dialog>

      <Dialog open={actions.deleteOpen} title={actions.isTrackedOnSite ? "确认删除并下架？" : "确认删除草稿？"} onClose={() => actions.setDeleteOpen(false)}>
        <p style={{ margin: 0 }}>
          {actions.isTrackedOnSite
            ? `将删除 ${item.slug} 并触发网站下架（历史版本保留）。`
            : `将删除本地草稿 ${item.slug}，未保存修改无法找回。`}
        </p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={() => actions.setDeleteOpen(false)}>取消</button>
          <button type="button" className="btn btn-danger" disabled={actions.deletePending} onClick={() => void actions.handleDelete()}>
            {actions.deletePending ? "处理中…" : actions.isTrackedOnSite ? "确认删除并下架" : "确认删除"}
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
        <ContentHistoryPanel slug={item.slug} onRestore={(raw, v) => { setDraft(raw); setHistoryOpen(false); actions.setStatusMessage(`已载入 v${v} 为草稿`); }} />
      </Dialog>

      <Dialog open={previewOpen} variant="drawer" className="editorial-preview-drawer" title="前台阅读预览" onClose={() => setPreviewOpen(false)}>
        <ArticleEditorialPreview title={displayTitle} body={parsed.body} />
      </Dialog>

      <GoodloopSyncDialog
        open={actions.goodloop.dialogOpen}
        slug={item.slug}
        containers={actions.goodloop.containers}
        pages={actions.goodloop.pages}
        pageTitles={actions.goodloop.pageTitles}
        currentLocation={actions.goodloop.location}
        submitting={actions.goodloop.submitting}
        errorMessage={actions.goodloop.dialogError}
        onClose={actions.goodloop.closeDialog}
        onRequestPreview={actions.goodloop.requestPreview}
        onConfirmPublish={actions.goodloop.confirmPublish}
      />
    </>
  );
}
