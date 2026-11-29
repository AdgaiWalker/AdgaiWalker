import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, BookmarkPlus, Check, Code2, Copy, Download, ExternalLink, Eye, EyeOff,
  History, RefreshCw, RotateCcw, Save, SlidersHorizontal, Trash2, UploadCloud,
} from "lucide-react";
import { buildXShareIntentUrl, getPublicPostUrl, type ContentVisibility } from "@walker/shared";
import { ADMIN_ROUTES as R } from "../../shared/routes";

export interface ReleaseStripView {
  show: boolean;
  tone: "" | "ok" | "warn" | "err";
  text: string;
}

export function resolveReleaseStripView(input: {
  errorMessage: string | null;
  statusMessage: string | null;
  stage?: string;
  errorCode?: string | null;
  isDirty: boolean;
  isGitBusy: boolean;
  verifyingFresh: boolean;
  isStaleVerifying: boolean;
  showPublishedConfirm: boolean;
}): ReleaseStripView {
  const { errorMessage, statusMessage, stage, errorCode, isDirty, isGitBusy, verifyingFresh, isStaleVerifying, showPublishedConfirm } = input;
  const idleStageNotice = !isDirty && (stage === "PREPARED" || isStaleVerifying || stage === "FAILED" || stage === "UNKNOWN");
  const show = Boolean(errorMessage || statusMessage || isGitBusy || verifyingFresh || idleStageNotice || showPublishedConfirm);
  const tone: ReleaseStripView["tone"] = errorMessage || stage === "FAILED"
    ? "err"
    : stage === "PREPARED" || stage === "UNKNOWN" || isStaleVerifying
      ? "warn"
      : showPublishedConfirm ? "ok" : "";
  let text = errorMessage ?? statusMessage ?? "";
  if (!text) {
    if (isGitBusy || verifyingFresh) text = `发布进行中（${stage}），后台自动核验中…`;
    else if (stage === "PREPARED") text = "存在未推送的待发布单，可直接点击更新或取消";
    else if (isStaleVerifying) text = "上次发布超时未确证，可点击核对或直接重新上线";
    else if (stage === "UNKNOWN") text = "上次发布结果待核对，请点击核对确认状态";
    else if (stage === "FAILED") text = `上次发布失败：${errorCode ?? "请重试"}`;
    else if (showPublishedConfirm) text = "已在线上确证";
  }
  return { show, tone, text };
}

export function ContentEditorHeader(props: {
  slug: string;
  displayTitle: string;
  visibility: ContentVisibility;
  versionCount: number;
  isDirty: boolean;
  isLive: boolean;
  isTrackedOnSite: boolean;
  isGitBusy: boolean;
  publishing: boolean;
  savingPending: boolean;
  deletePending: boolean;
  reconcileOrVerifyPending: boolean;
  cancelPending: boolean;
  copiedShare: boolean;
  rawYamlMode: boolean;
  showPublishedConfirm: boolean;
  stage?: string;
  hasRelease: boolean;
  strip: ReleaseStripView;
  conflict: { remoteRaw: string; remoteHash: string } | null;
  draft: string;
  onSave: () => void;
  onPublish: () => void;
  onCopyShare: () => void;
  onShareX: () => void;
  onOpenTagPublish: () => void;
  onOpenHistory: () => void;
  onOpenContinue: () => void;
  onTogglePrivacy: () => void;
  onToggleRawMode: () => void;
  onExportMarkdown: () => void;
  onDiscardDraft: () => void;
  onOpenDelete: () => void;
  onCheckRelease: () => void;
  onCancelRelease: () => void;
  onResolveConflictMine: (remoteHash: string) => void;
  onResolveConflictRemote: () => void;
}) {
  const menuRef = useRef<HTMLDetailsElement>(null);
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

  const {
    slug, displayTitle, visibility, versionCount, isDirty, isLive, isTrackedOnSite, isGitBusy, publishing,
    savingPending, deletePending, reconcileOrVerifyPending, cancelPending, copiedShare, rawYamlMode,
    showPublishedConfirm, stage, hasRelease, strip, conflict, draft,
  } = props;

  return (
    <>
      <div className="editor-bar">
        <div className="editor-bar-left">
          <Link to={R.content} className="icon-btn" aria-label="返回文章列表"><ArrowLeft size={16} aria-hidden="true" /><span>文章</span></Link>
          <span className="muted mono">{slug}</span>
          {visibility === "draft" ? <span className="badge amber">草稿</span> : visibility === "private" ? <span className="badge">私密</span> : null}
          {versionCount > 0 ? (
            <button type="button" className="badge" onClick={props.onOpenHistory} title="查看里程碑版本历史">v{versionCount}</button>
          ) : null}
        </div>
        <div className="editor-bar-right">
          {isDirty ? (
            <button type="button" className="btn" disabled={savingPending} onClick={props.onSave}>
              <Save size={14} aria-hidden="true" />{savingPending ? "保存中…" : "保存"}
            </button>
          ) : null}
          <button type="button" className={isLive && !isDirty ? "btn" : "btn btn-primary"} disabled={isGitBusy || publishing} onClick={props.onPublish}>
            <UploadCloud size={14} aria-hidden="true" />{isGitBusy || publishing ? "上线中…" : isTrackedOnSite || versionCount > 0 ? "更新上线" : "发布上线"}
          </button>
          <details ref={menuRef} className="editor-menu">
            <summary className="btn"><SlidersHorizontal size={14} aria-hidden="true" />选项</summary>
            <div className="editor-menu-pop" role="menu">
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onCopyShare(); }}>{copiedShare ? <Check size={14} /> : <Copy size={14} />}复制分享文案</button>
              <a className="editor-menu-item" href={buildXShareIntentUrl({ title: displayTitle, slug })} target="_blank" rel="noreferrer" onClick={() => { closeMenu(); props.onShareX(); }}><ExternalLink size={14} />去 X 发帖</a>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onOpenTagPublish(); }}><BookmarkPlus size={14} />封存版本 v{versionCount + 1}</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onOpenHistory(); }}><History size={14} />历史版本 ({versionCount})</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onOpenContinue(); }}><ArrowRight size={14} />续写下一篇</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onTogglePrivacy(); }}>
                {visibility === "private" ? <Eye size={14} /> : <EyeOff size={14} />}{visibility === "private" ? "转为公开草稿" : "设为私密"}
              </button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onToggleRawMode(); }}><Code2 size={14} />{rawYamlMode ? "返回画布" : "源码"}</button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onExportMarkdown(); }}><Download size={14} />导出 Markdown</button>
              {isTrackedOnSite && (isDirty || !isLive) ? (
                <button type="button" className="editor-menu-item" disabled={deletePending} onClick={() => { closeMenu(); props.onDiscardDraft(); }}><RotateCcw size={14} />还原线上版</button>
              ) : null}
              <button type="button" className="editor-menu-item is-danger" onClick={() => { closeMenu(); props.onOpenDelete(); }}><Trash2 size={14} />{isTrackedOnSite ? "删除并下架文章" : "删除草稿"}</button>
            </div>
          </details>
        </div>
      </div>

      {strip.show ? (
        <div className={`release-strip ${strip.tone}`.trim()} role="status">
          <span>{strip.text}</span>
          <div className="action-row">
            {showPublishedConfirm ? (
              <>
                <a className="btn btn-ghost" href={getPublicPostUrl(slug)} target="_blank" rel="noreferrer"><ExternalLink size={13} /> 打开文章</a>
                <button type="button" className="btn btn-ghost" onClick={props.onCopyShare}>{copiedShare ? <Check size={13} /> : <Copy size={13} />}{copiedShare ? "已复制" : "复制分享"}</button>
              </>
            ) : null}
            {hasRelease && (stage === "UNKNOWN" || stage === "VERIFYING") ? (
              <button type="button" className="btn" disabled={reconcileOrVerifyPending} onClick={props.onCheckRelease}><RefreshCw size={13} /> 立即核对</button>
            ) : null}
            {hasRelease && (stage === "PREPARED" || stage === "UNKNOWN") ? (
              <button type="button" className="btn btn-ghost" disabled={cancelPending} onClick={props.onCancelRelease}>取消发布单</button>
            ) : null}
          </div>
        </div>
      ) : null}

      {conflict ? (
        <section className="panel" role="alert">
          <div className="panel-heading">
            <h2>检测到外部更新冲突</h2>
            <div className="action-row">
              <button type="button" className="btn btn-primary" onClick={() => props.onResolveConflictMine(conflict.remoteHash)}>保留我的并覆盖</button>
              <button type="button" className="btn" onClick={props.onResolveConflictRemote}>采用远端版本</button>
            </div>
          </div>
          <div className="conflict-grid">
            <div><strong className="muted">我的编辑</strong><pre>{draft}</pre></div>
            <div><strong className="muted">远端最新</strong><pre>{conflict.remoteRaw}</pre></div>
          </div>
        </section>
      ) : null}
    </>
  );
}
