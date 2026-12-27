/**
 * 文章译文编辑画布 — 复用 LiveMarkdownEditor (Milkdown Crepe) + 乐观锁保存 + L3 弹窗确认发布/删除。
 * 遵循单点注意力与手改硬锁：独立顶栏避免与中文主栏双焦点；未保存改动存在时后台刷新绝不覆写草稿；
 * 未创建译文时不展示发布/删除按钮；发布与删除均要求非阻塞 Dialog 显式确认（取消发 0 请求）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Code2, ExternalLink, Save, Trash2, UploadCloud } from "lucide-react";
import {
  buildTranslationTemplate,
  LOCALE_META,
  localizePath,
  SITE_ORIGIN,
  type SecondaryLocale,
} from "@walker/shared/i18n";
import {
  useContentTranslation,
  useDeleteContentTranslation,
  usePublishContentTranslation,
  useSaveContentTranslation,
} from "../../api/queries";
import { Dialog } from "../../components/Dialog";
import { ErrorState, LoadingState } from "../../components/States";
import { parseDocFrontmatter, sanitizeMarkdownBody } from "../../shared/frontmatter-core";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import { EditorMediaStatusBar, MediaPickerButton } from "./EditorMediaStatusBar";
import { LiveMarkdownEditor, type LiveMarkdownEditorHandle } from "./LiveMarkdownEditor";
import { useEditorMediaUpload } from "./useEditorMediaUpload";

interface Props {
  slug: string;
  locale: SecondaryLocale;
  sourceTitle: string;
  sourceSummary: string;
  sourceBody: string;
  onBackToPrimary: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function ContentTranslationEditor({
  slug,
  locale,
  sourceTitle,
  sourceSummary,
  sourceBody,
  onBackToPrimary,
  onDirtyChange,
}: Props) {
  const localeMeta = LOCALE_META[locale];
  const query = useContentTranslation(slug, locale);
  const saveMutation = useSaveContentTranslation();
  const publishMutation = usePublishContentTranslation();
  const deleteMutation = useDeleteContentTranslation();

  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [rawMode, setRawMode] = useState(false);
  const [rawDraft, setRawDraft] = useState("");
  const [savedSignature, setSavedSignature] = useState("");
  const [expectedHash, setExpectedHash] = useState<string | null>(null);
  const [existsOnDisk, setExistsOnDisk] = useState(false);
  const [notice, setNotice] = useState<{ tone: "" | "ok" | "warn" | "err"; text: string; publishedUrl?: string } | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const hydratedKeyRef = useRef<string>("");
  const isDirtyRef = useRef(false);
  const trEditorRef = useRef<LiveMarkdownEditorHandle>(null);

  const insertMediaMarkdown = useCallback((snippet: string) => {
    if (trEditorRef.current) {
      trEditorRef.current.insertMarkdown(snippet);
      return;
    }
    setBody((prev) => `${prev.replace(/\s+$/, "")}\n\n${snippet}\n`);
  }, []);
  const mediaUpload = useEditorMediaUpload(insertMediaMarkdown);

  const detail = query.data;

  const currentSignature = useMemo(
    () => (rawMode ? `raw:${rawDraft}` : `fields:${title}\0${summary}\0${body}`),
    [rawMode, rawDraft, title, summary, body],
  );
  const isDirty = hydratedKeyRef.current !== "" && currentSignature !== savedSignature;
  isDirtyRef.current = isDirty;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => () => { onDirtyChange?.(false); }, [onDirtyChange]);

  // 初次加载或远端在非脏态变更时同步本地表单；手改脏态硬锁绝不覆写
  useEffect(() => {
    if (!detail) return;
    const key = `${detail.slug}:${detail.locale}:${detail.hash ?? "none"}`;
    if (hydratedKeyRef.current === key) return;
    if (hydratedKeyRef.current !== "" && isDirtyRef.current) return;
    hydratedKeyRef.current = key;
    const nextTitle = detail.exists ? detail.title : "";
    const nextSummary = detail.exists ? detail.summary : "";
    const nextBody = detail.exists ? detail.body : "";
    const nextRaw = detail.exists
      ? detail.raw
      : buildTranslationTemplate({
          title: "",
          summary: "",
          sourceHash: detail.sourceCurrentHash,
          body: "",
        });
    setTitle(nextTitle);
    setSummary(nextSummary);
    setBody(nextBody);
    setRawDraft(nextRaw);
    setExistsOnDisk(detail.exists);
    setExpectedHash(detail.hash);
    setSavedSignature(rawMode ? `raw:${nextRaw}` : `fields:${nextTitle}\0${nextSummary}\0${nextBody}`);
  }, [detail, rawMode]);

  const buildCurrentRaw = useCallback(() => {
    if (!detail) return "";
    if (rawMode) return rawDraft;
    return buildTranslationTemplate({
      title: title.trim() || slug,
      summary: summary.trim(),
      sourceHash: detail.sourceCurrentHash,
      body,
    });
  }, [detail, rawMode, rawDraft, title, summary, slug, body]);

  const handleSave = useCallback(async () => {
    if (!detail) return;
    setNotice(null);
    const nextRaw = buildCurrentRaw();
    if (!rawMode && !title.trim() && !body.trim()) {
      setNotice({ tone: "err", text: "请先填写英文标题或正文再保存" });
      return;
    }
    try {
      const saved = await saveMutation.mutateAsync({
        slug,
        locale,
        raw: nextRaw,
        expectedHash,
      });
      hydratedKeyRef.current = `${saved.slug}:${saved.locale}:${saved.hash ?? "none"}`;
      setTitle(saved.title);
      setSummary(saved.summary);
      setBody(saved.body);
      setRawDraft(saved.raw);
      setExistsOnDisk(saved.exists);
      setExpectedHash(saved.hash);
      setSavedSignature(rawMode ? `raw:${saved.raw}` : `fields:${saved.title}\0${saved.summary}\0${saved.body}`);
      setNotice({ tone: "ok", text: "译文已保存到本地（尚未推送上线）" });
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "保存译文失败" });
    }
  }, [detail, buildCurrentRaw, rawMode, title, body, saveMutation, slug, locale, expectedHash]);

  // ⌘S 保存当前译文，避免与中文主编辑页快捷键串扰
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if ((isDirtyRef.current || !existsOnDisk) && !saveMutation.isPending) {
          void saveRef.current();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [existsOnDisk, saveMutation.isPending]);

  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState error={query.error} retry={query.refetch} />;
  if (!detail) return null;

  const toggleRawMode = () => {
    setNotice(null);
    if (!rawMode) {
      const nextRaw = buildCurrentRaw();
      setRawDraft(nextRaw);
      if (!isDirty) setSavedSignature(`raw:${nextRaw}`);
      setRawMode(true);
      return;
    }
    const parsedRaw = parseDocFrontmatter(rawDraft);
    if (!parsedRaw.hasFrontmatter) {
      setNotice({ tone: "err", text: "源码缺少有效 YAML frontmatter（---），修正后再切回画布" });
      return;
    }
    const wasClean = !isDirty;
    setTitle(parsedRaw.title);
    setSummary(parsedRaw.summary);
    setBody(parsedRaw.body);
    if (wasClean) {
      setSavedSignature(`fields:${parsedRaw.title}\0${parsedRaw.summary}\0${parsedRaw.body}`);
    }
    setRawMode(false);
  };

  const handleConfirmPublish = async () => {
    setPublishOpen(false);
    setNotice(null);
    try {
      const res = await publishMutation.mutateAsync({ slug, locale });
      const url = `${SITE_ORIGIN}${localizePath(`/posts/${encodeURIComponent(slug)}`, locale)}`;
      setNotice({
        tone: "ok",
        text: res.noop ? "线上已是最新译文，无需重复推送" : "英文译文已推送到 GitHub，等待网站构建上线",
        publishedUrl: url,
      });
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "发布译文失败" });
    }
  };

  const handleConfirmDelete = async () => {
    setDeleteOpen(false);
    setNotice(null);
    try {
      const res = await deleteMutation.mutateAsync({ slug, locale });
      const nextEmptyRaw = buildTranslationTemplate({
        title: "",
        summary: "",
        sourceHash: detail.sourceCurrentHash,
        body: "",
      });
      hydratedKeyRef.current = `${slug}:${locale}:none`;
      setTitle("");
      setSummary("");
      setBody("");
      setRawDraft(nextEmptyRaw);
      setExistsOnDisk(false);
      setExpectedHash(null);
      setSavedSignature(rawMode ? `raw:${nextEmptyRaw}` : "fields:\0\0");
      setNotice({
        tone: "ok",
        text: res.scope === "remote" ? "已从 GitHub 删除英文译文" : "已删除本地英文译文草稿",
      });
    } catch (err) {
      setNotice({ tone: "err", text: err instanceof Error ? err.message : "删除译文失败" });
    }
  };

  const statusLabel = !existsOnDisk
    ? "未翻译"
    : detail.status === "synced"
      ? "已同步"
      : "原文已更新 · 待核对";
  const statusClass = !existsOnDisk
    ? "badge"
    : detail.status === "synced"
      ? "badge green"
      : "badge amber";
  const canPublish = existsOnDisk && !isDirty;
  const busy = saveMutation.isPending || publishMutation.isPending || deleteMutation.isPending;

  return (
    <div className="stack" data-slot="translation-editor">
      <div className="editor-bar">
        <div className="editor-bar-left">
          <Link to={R.content} className="icon-btn" aria-label="返回文章列表">
            <ArrowLeft size={16} aria-hidden="true" />
          </Link>
          <span className="muted mono">{slug}</span>
          <div className="locale-switch" role="group" aria-label="编辑语言切换">
            <button type="button" className="locale-switch-btn" onClick={onBackToPrimary}>
              中文原文
            </button>
            <button type="button" className="locale-switch-btn is-active" aria-pressed="true">
              {localeMeta.shortLabel} 译文
            </button>
          </div>
          <span className={statusClass}>{statusLabel}</span>
        </div>
        <div className="editor-bar-right">
          <button type="button" className="btn btn-ghost" onClick={toggleRawMode}>
            <Code2 size={14} aria-hidden="true" />{rawMode ? "画布" : "源码"}
          </button>
          {isDirty || !existsOnDisk ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              <Save size={14} aria-hidden="true" />{saveMutation.isPending ? "保存中…" : "保存译文"}
            </button>
          ) : null}
          {existsOnDisk ? (
            <button
              type="button"
              className={canPublish ? "btn btn-primary" : "btn"}
              disabled={busy || isDirty}
              title={isDirty ? "请先保存译文后再发布" : "推送英文译文到 GitHub"}
              onClick={() => setPublishOpen(true)}
            >
              <UploadCloud size={14} aria-hidden="true" />{publishMutation.isPending ? "发布中…" : "发布译文"}
            </button>
          ) : null}
          {existsOnDisk ? (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 size={14} aria-hidden="true" />删除译文
            </button>
          ) : null}
        </div>
      </div>

      {existsOnDisk && detail.status === "stale" && !notice ? (
        <div className="release-strip warn" role="status">
          <span>中文原文在译文保存后有新修改，核对内容并保存译文即可同步状态。</span>
        </div>
      ) : null}

      {notice ? (
        <div className={`release-strip ${notice.tone}`.trim()} role={notice.tone === "err" ? "alert" : "status"}>
          <span>{notice.text}</span>
          {notice.publishedUrl ? (
            <a className="btn btn-ghost" href={notice.publishedUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={13} aria-hidden="true" />查看英文页
            </a>
          ) : null}
        </div>
      ) : null}

      <details className="tr-source-ref">
        <summary>对照中文原文（{sourceTitle || slug}）</summary>
        <div className="tr-source-ref-body">
          <p className="tr-source-title">{sourceTitle || slug}</p>
          {sourceSummary ? <p className="muted" style={{ margin: "4px 0 10px" }}>{sourceSummary}</p> : null}
          <pre className="tr-source-pre">{sourceBody.trim() || "（正文为空）"}</pre>
        </div>
      </details>

      {rawMode ? (
        <div className="editor-sheet">
          <textarea
            aria-label="译文原始 Markdown 源码"
            className="editor-canvas"
            data-user-dirty={isDirty ? "true" : "false"}
            value={rawDraft}
            onChange={(e) => { setRawDraft(sanitizeMarkdownBody(e.target.value)); setNotice(null); }}
          />
        </div>
      ) : (
        <div className="editor-sheet">
          <input
            type="text"
            aria-label="英文标题"
            className="editor-title-input"
            placeholder="English title"
            data-user-dirty={isDirty ? "true" : "false"}
            value={title}
            onChange={(e) => { setTitle(e.target.value); setNotice(null); }}
          />
          <div className="editor-meta-strip">
            <input
              type="text"
              aria-label="英文摘要"
              className="tr-summary-input"
              placeholder="One-sentence English summary (for list and SEO)"
              data-user-dirty={isDirty ? "true" : "false"}
              value={summary}
              onChange={(e) => { setSummary(e.target.value); setNotice(null); }}
            />
            <MediaPickerButton disabled={mediaUpload.uploading} onSelectFiles={(files) => void mediaUpload.handleFiles(files)} />
          </div>
          <EditorMediaStatusBar
            status={mediaUpload.status}
            onCancel={mediaUpload.cancelUpload}
            onDismiss={mediaUpload.clearStatus}
          />
          <LiveMarkdownEditor
            ref={trEditorRef}
            key={`${slug}:${locale}`}
            value={body}
            onChange={(nextBody) => { setBody(nextBody); setNotice(null); }}
            onMediaFiles={(files) => void mediaUpload.handleFiles(files)}
            onUploadImage={mediaUpload.uploadForMilkdownBlock}
            onUploadPoster={mediaUpload.uploadVideoPoster}
          />
        </div>
      )}

      <Dialog open={publishOpen} title={`确认发布 ${localeMeta.shortLabel} 译文？`} onClose={() => setPublishOpen(false)}>
        <p style={{ margin: 0 }}>
          将把 <code>content/log/{locale}/{slug}.md</code> 推送到 GitHub 触发网站构建；可见性与 AI 策略继续继承中文主文章。
        </p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={() => setPublishOpen(false)}>取消</button>
          <button type="button" className="btn btn-primary" disabled={publishMutation.isPending} onClick={() => void handleConfirmPublish()}>
            {publishMutation.isPending ? "发布中…" : "确认发布"}
          </button>
        </div>
      </Dialog>

      <Dialog open={deleteOpen} title={`确认删除 ${localeMeta.shortLabel} 译文？`} onClose={() => setDeleteOpen(false)}>
        <p style={{ margin: 0 }}>
          将删除 <code>content/log/{locale}/{slug}.md</code>（若已上线则同步从 GitHub 移除），不影响中文原文。
        </p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={() => setDeleteOpen(false)}>取消</button>
          <button type="button" className="btn btn-danger" disabled={deleteMutation.isPending} onClick={() => void handleConfirmDelete()}>
            {deleteMutation.isPending ? "删除中…" : "确认删除"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
