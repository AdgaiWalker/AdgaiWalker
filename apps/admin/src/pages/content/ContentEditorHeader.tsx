import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeft, Check, Code2, Copy, Download, ExternalLink, Eye, EyeOff,
  MoreHorizontal, RefreshCw, RotateCcw, Save, Trash2, UploadCloud,
} from "lucide-react";
import { buildXShareIntentUrl, getPublicPostUrl, type ContentVisibility } from "@walker/shared";
import { ADMIN_ROUTES as R } from "../../shared/routes";

export interface ReleaseStripView { show: boolean; tone: "" | "ok" | "warn" | "err"; text: string; }

export function resolveReleaseStripView(input: {
  errorMessage: string | null; statusMessage: string | null; stage?: string; errorCode?: string | null;
  isDirty: boolean; isGitBusy: boolean; verifyingFresh: boolean; isStaleVerifying: boolean; showPublishedConfirm: boolean; elapsedSec?: number;
}): ReleaseStripView {
  const { errorMessage, statusMessage, stage, errorCode, isDirty, isGitBusy, verifyingFresh, isStaleVerifying, showPublishedConfirm, elapsedSec = 0 } = input;
  const verifyingActive = verifyingFresh && !isDirty;
  const idleStageNotice = !isDirty && (stage === "PREPARED" || isStaleVerifying || stage === "FAILED" || stage === "UNKNOWN");
  const show = Boolean(errorMessage || statusMessage || isGitBusy || verifyingActive || idleStageNotice || showPublishedConfirm);
  const tone: ReleaseStripView["tone"] = errorMessage || stage === "FAILED" ? "err" : stage === "PREPARED" || stage === "UNKNOWN" || isStaleVerifying ? "warn" : showPublishedConfirm ? "ok" : "";
  let text = errorMessage ?? "";
  if (!text) {
    if (isGitBusy) text = `正在推送（${elapsedSec}s）`;
    else if (verifyingActive) text = `等待线上生效（${elapsedSec}s）`;
    else if (showPublishedConfirm) text = "已在线上确证";
    else if (statusMessage) text = statusMessage;
    else if (stage === "PREPARED") text = "有待推送发布单";
    else if (isStaleVerifying) text = "上次发布超时未确证";
    else if (stage === "UNKNOWN") text = "发布结果待核对";
    else if (stage === "FAILED") text = `发布失败：${errorCode ?? "请重试"}`;
  }
  return { show, tone, text };
}

export function ContentEditorHeader(props: {
  slug: string; displayTitle: string; visibility: ContentVisibility; versionCount: number;
  isDirty: boolean; isLive: boolean; isTrackedOnSite: boolean; isReleaseInFlight: boolean; isStaleVerifying: boolean;
  elapsedSec: number; publishing: boolean; savingPending: boolean; deletePending: boolean;
  reconcileOrVerifyPending: boolean; cancelPending: boolean; copiedShare: boolean; rawYamlMode: boolean;
  showPublishedConfirm: boolean; stage?: string; hasRelease: boolean; strip: ReleaseStripView;
  conflict: { remoteRaw: string; remoteHash: string } | null; draft: string;
  onSave: () => void; onPublish: (note?: string) => void; onCopyShare: () => void; onShareX: () => void;
  onOpenHistory: () => void; onTogglePrivacy: () => void; onToggleRawMode: () => void;
  onExportMarkdown: () => void; onDiscardDraft: () => void; onOpenDelete: () => void;
  onCheckRelease: () => void; onCancelRelease: () => void;
  onResolveConflictMine: (remoteHash: string) => void; onResolveConflictRemote: () => void;
}) {
  const menuRef = useRef<HTMLDetailsElement>(null);
  const updateRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [updateNote, setUpdateNote] = useState("");
  const closeMenu = () => { if (menuRef.current) menuRef.current.open = false; };

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.open && !menuRef.current.contains(target)) closeMenu();
      if (updateOpen && updateRef.current && !updateRef.current.contains(target)) setUpdateOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") { closeMenu(); setUpdateOpen(false); } };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("pointerdown", onPointerDown); window.removeEventListener("keydown", onEsc); };
  }, [updateOpen]);

  useEffect(() => { if (updateOpen) noteInputRef.current?.focus(); }, [updateOpen]);

  const {
    slug, displayTitle, visibility, versionCount, isDirty, isLive, isTrackedOnSite, isReleaseInFlight, isStaleVerifying, elapsedSec, publishing,
    savingPending, deletePending, reconcileOrVerifyPending, cancelPending, copiedShare, rawYamlMode,
    showPublishedConfirm, stage, hasRelease, strip, conflict, draft,
  } = props;

  const isUpdateMode = isTrackedOnSite || versionCount > 0;
  const publishLabel = publishing ? "上线中…" : stage === "VERIFYING" && isReleaseInFlight ? "上线核验中…" : isReleaseInFlight ? "上线中…" : isUpdateMode ? "更新" : "发布";

  const handlePublishClick = () => {
    if (!isUpdateMode || visibility === "private") { setUpdateOpen(false); props.onPublish(); return; }
    setUpdateNote(""); setUpdateOpen((v) => !v);
  };

  const handleUpdateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const note = updateNote.trim();
    setUpdateOpen(false); setUpdateNote("");
    props.onPublish(note || undefined);
  };

  return (
    <>
      <div className="editor-bar">
        <div className="editor-bar-left">
          <Link to={R.content} className="icon-btn" aria-label="返回文章列表"><ArrowLeft size={16} aria-hidden="true" /></Link>
          <span className="muted mono">{slug}</span>
          {visibility === "draft" ? <span className="badge amber">草稿</span> : visibility === "private" ? <span className="badge">私密</span> : null}
          {versionCount > 0 ? <button type="button" className="badge" onClick={props.onOpenHistory} title="版本历史">v{versionCount}</button> : null}
        </div>
        <div className="editor-bar-right">
          {isDirty ? (
            <button type="button" className="btn" disabled={savingPending} onClick={props.onSave}>
              <Save size={14} aria-hidden="true" />{savingPending ? "保存中…" : "保存"}
            </button>
          ) : null}
          {isTrackedOnSite && (isDirty || !isLive) ? (
            <button type="button" className="btn btn-ghost" disabled={deletePending} onClick={props.onDiscardDraft} title="还原线上版">
              <RotateCcw size={14} aria-hidden="true" />还原
            </button>
          ) : null}
          {isLive ? (
            <button type="button" className="btn btn-ghost" onClick={props.onCopyShare}>
              {copiedShare ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copiedShare ? "已复制" : "分享"}
            </button>
          ) : null}
          <div className="popover-anchor" ref={updateRef}>
            <button
              type="button" className={isLive && !isDirty ? "btn" : "btn btn-primary"}
              disabled={isReleaseInFlight || publishing} aria-expanded={isUpdateMode ? updateOpen : undefined} onClick={handlePublishClick}
            >
              <UploadCloud size={14} aria-hidden="true" />{publishLabel}
            </button>
            {updateOpen && isUpdateMode ? (
              <div className="inline-popover inline-popover-right" role="dialog" aria-label="更新文章">
                <form noValidate className="inline-popover-form" onSubmit={handleUpdateSubmit}>
                  <input ref={noteInputRef} type="text" autoFocus placeholder="修订说明（留空静默修字，填写封存版本并排回首页）" value={updateNote} onChange={(e) => setUpdateNote(e.target.value)} />
                  <button type="submit" className="btn btn-primary" disabled={isReleaseInFlight || publishing}>确定</button>
                </form>
              </div>
            ) : null}
          </div>
          <details ref={menuRef} className="editor-menu">
            <summary className="icon-btn" aria-label="更多操作"><MoreHorizontal size={16} aria-hidden="true" /></summary>
            <div className="editor-menu-pop" role="menu">
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onTogglePrivacy(); }}>
                {visibility === "private" ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
                {visibility === "private" ? "转为公开" : "设为私密"}
              </button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onToggleRawMode(); }}>
                <Code2 size={14} aria-hidden="true" />{rawYamlMode ? "画布" : "源码"}
              </button>
              <button type="button" className="editor-menu-item" onClick={() => { closeMenu(); props.onExportMarkdown(); }}>
                <Download size={14} aria-hidden="true" />导出 Markdown
              </button>
              <button type="button" className="editor-menu-item is-danger" onClick={() => { closeMenu(); props.onOpenDelete(); }}>
                <Trash2 size={14} aria-hidden="true" />删除
              </button>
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
                <a className="btn btn-ghost" href={getPublicPostUrl(slug)} target="_blank" rel="noreferrer"><ExternalLink size={13} aria-hidden="true" />打开</a>
                <button type="button" className="btn btn-ghost" onClick={props.onCopyShare}>{copiedShare ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}{copiedShare ? "已复制" : "复制"}</button>
                <a className="btn btn-ghost" href={buildXShareIntentUrl({ title: displayTitle, slug })} target="_blank" rel="noreferrer" onClick={props.onShareX}><ExternalLink size={13} aria-hidden="true" />发 X</a>
              </>
            ) : null}
            {hasRelease && (stage === "UNKNOWN" || isStaleVerifying || (stage === "VERIFYING" && elapsedSec >= 45)) ? (
              <button type="button" className="btn" disabled={reconcileOrVerifyPending} onClick={props.onCheckRelease}><RefreshCw size={13} aria-hidden="true" />立即核对</button>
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
