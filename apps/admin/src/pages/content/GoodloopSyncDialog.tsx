import { useEffect, useMemo, useRef, useState } from "react";
import type {
  GoodloopContainerSummary,
  GoodloopInsertPosition,
  GoodloopPublishPreviewResponse,
  GoodloopPublishRequest,
  GoodloopPublishTarget,
  GoodloopSlugLocation,
  GoodloopTreePageSummary,
} from "@walker/shared/goodloop";
import { Dialog } from "../../components/Dialog";

export interface GoodloopSyncDialogProps {
  open: boolean;
  slug: string;
  containers: GoodloopContainerSummary[];
  pages: GoodloopTreePageSummary[];
  pageTitles: Record<string, string>;
  currentLocation?: GoodloopSlugLocation | null;
  submitting?: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  onRequestPreview: (target: GoodloopPublishTarget, signal: AbortSignal) => Promise<GoodloopPublishPreviewResponse>;
  onConfirmPublish: (payload: GoodloopPublishRequest) => void | Promise<void>;
}

function encodePosition(pos: GoodloopInsertPosition): string {
  if (pos === "first" || pos === "last") return pos;
  return `after:${pos.after}`;
}

function decodePosition(raw: string): GoodloopInsertPosition {
  if (raw === "first" || raw === "last") return raw;
  return { after: raw.slice("after:".length) };
}

/**
 * Goodloop 发布/替换二次确认弹窗（直引 @walker/shared SSOT）：
 * - 静息态（open === false）零渲染
 * - 支持「放进格子（新页）：选格子 + 第 1 篇 / 某篇之后 / 末尾」或「替换已有一页」
 * - 实时只读预览：展示服务端计算的 TextDiffSummary 新旧对比、被引用锚点提醒、无法链接的 [[双链]] 与组件替换提醒
 * - 取消立即通过 AbortController 中止在途预览且零写请求；确认显式传 confirm: true
 */
export function GoodloopSyncDialog({
  open,
  slug,
  containers,
  pages,
  pageTitles,
  currentLocation = null,
  submitting = false,
  errorMessage = null,
  onClose,
  onRequestPreview,
  onConfirmPublish,
}: GoodloopSyncDialogProps) {
  const [mode, setMode] = useState<"insert" | "replace">("insert");
  const [groupId, setGroupId] = useState("");
  const [positionKey, setPositionKey] = useState("last");
  const [replaceDoc, setReplaceDoc] = useState("");
  const [preview, setPreview] = useState<GoodloopPublishPreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const previewFnRef = useRef(onRequestPreview);
  previewFnRef.current = onRequestPreview;
  const initializedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initializedForRef.current = null;
      setPreview(null);
      setPreviewError(null);
      setPreviewing(false);
      return;
    }
    if (initializedForRef.current === slug) return;
    initializedForRef.current = slug;
    if (currentLocation) {
      setMode("replace");
      setReplaceDoc(currentLocation.doc);
      setGroupId(currentLocation.groupId);
      setPositionKey("last");
    } else {
      setMode("insert");
      setGroupId(containers[0]?.id ?? "");
      setPositionKey("last");
      setReplaceDoc(pages[0]?.doc ?? "");
    }
  }, [open, slug, currentLocation, containers, pages]);

  const selectedContainer = useMemo(
    () => containers.find((c) => c.id === groupId) ?? containers[0] ?? null,
    [containers, groupId],
  );

  const currentTarget = useMemo<GoodloopPublishTarget | null>(() => {
    if (mode === "replace") {
      const targetDoc = replaceDoc || pages[0]?.doc;
      return targetDoc ? { mode: "replace", doc: targetDoc } : null;
    }
    const gid = selectedContainer?.id;
    return gid ? { mode: "insert", groupId: gid, position: decodePosition(positionKey) } : null;
  }, [mode, replaceDoc, pages, selectedContainer, positionKey]);

  useEffect(() => {
    if (!open || !currentTarget) return;
    const ac = new AbortController();
    setPreviewing(true);
    setPreviewError(null);
    previewFnRef
      .current(currentTarget, ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        setPreview(res);
      })
      .catch((err) => {
        if (ac.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setPreview(null);
        setPreviewError(err instanceof Error ? err.message : "预览加载失败");
      })
      .finally(() => {
        if (!ac.signal.aborted) setPreviewing(false);
      });
    return () => {
      ac.abort();
    };
  }, [open, currentTarget]);

  if (!open) return null;

  const canConfirm = Boolean(currentTarget && !submitting && !previewing && !previewError);
  const dialogTitle = currentLocation ? "更新 Goodloop 页面" : "同时发到 Goodloop";
  const showDiff = Boolean(preview && preview.existingMarkdown !== null && preview.diff.lines.length > 0);

  const handleGroupChange = (nextGroupId: string) => {
    setGroupId(nextGroupId);
    setPositionKey("last");
  };

  const handleConfirm = () => {
    if (!currentTarget || submitting) return;
    void onConfirmPublish({ slug, target: currentTarget, confirm: true });
  };

  return (
    <Dialog open={open} title={dialogTitle} dismissible={!submitting} onClose={onClose}>
      <div className="stack">
        <div className="chip-row" role="radiogroup" aria-label="发布方式">
          <button
            type="button"
            className={`chip ${mode === "insert" ? "is-active" : ""}`}
            aria-pressed={mode === "insert"}
            disabled={containers.length === 0 || submitting}
            onClick={() => setMode("insert")}
          >
            放进格子（新页）
          </button>
          <button
            type="button"
            className={`chip ${mode === "replace" ? "is-active" : ""}`}
            aria-pressed={mode === "replace"}
            disabled={pages.length === 0 || submitting}
            onClick={() => {
              setMode("replace");
              if (!replaceDoc && pages[0]) setReplaceDoc(pages[0].doc);
            }}
          >
            替换已有一页
          </button>
        </div>

        {mode === "insert" ? (
          <div className="stack" data-slot="goodloop-insert-controls">
            <label className="field-col">
              <span className="muted">选择格子</span>
              <select
                aria-label="选择格子"
                value={selectedContainer?.id ?? ""}
                disabled={submitting || containers.length === 0}
                onChange={(e) => handleGroupChange(e.target.value)}
              >
                {containers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.pathTitles.join(" / ")}（{c.pages.length} 篇）
                  </option>
                ))}
              </select>
            </label>
            <label className="field-col">
              <span className="muted">放在第几篇</span>
              <select
                aria-label="选择位置"
                value={positionKey}
                disabled={submitting || !selectedContainer}
                onChange={(e) => setPositionKey(e.target.value)}
              >
                <option value="first">第 1 篇（原有页面顺延）</option>
                {(selectedContainer?.pages ?? []).map((p) => (
                  <option key={p.doc} value={encodePosition({ after: p.doc })}>
                    放在「{pageTitles[p.doc] || p.doc}」之后
                  </option>
                ))}
                <option value="last">末尾</option>
              </select>
            </label>
          </div>
        ) : (
          <label className="field-col" data-slot="goodloop-replace-controls">
            <span className="muted">选择要替换的页面（沿用原网址，主页不可替换）</span>
            <select
              aria-label="选择要替换的页面"
              value={replaceDoc}
              disabled={submitting || pages.length === 0}
              onChange={(e) => setReplaceDoc(e.target.value)}
            >
              {pages.map((p) => (
                <option key={p.doc} value={p.doc}>
                  {p.groupPath.join(" / ")} · {p.title}（{p.sourceKind === "iwalk" ? "iwalk 文章" : "原有页面"}）
                </option>
              ))}
            </select>
          </label>
        )}

        {previewing ? (
          <div className="muted" role="status" data-slot="goodloop-previewing">
            正在生成发布预览…
          </div>
        ) : null}

        {!previewing && preview ? (
          <div className="stack" data-slot="goodloop-preview-result">
            <div className="notice" style={{ marginBottom: 0 }}>
              <span className="muted">目标网址</span>
              <span className="mono">{preview.url}</span>
            </div>

            {preview.replacedHasComponents ? (
              <div className="notice" style={{ marginBottom: 0 }} role="alert" data-slot="goodloop-mdx-warning">
                <span className="badge amber">组件提醒</span>
                <span>原页面包含交互组件（如一键复制 Prompt / 知识关联区），替换后这些组件将消失。</span>
              </div>
            ) : null}

            {preview.referencedAnchors.length > 0 ? (
              <div className="stack" role="alert" data-slot="goodloop-anchor-warnings">
                <div className="action-row">
                  <span className="badge amber">锚点提醒</span>
                  <span className="muted">旧页中以下锚点被其他页面引用：</span>
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                  {preview.referencedAnchors.map((item) => {
                    const anchorLabel = item.anchor.startsWith("#") ? item.anchor : `#${item.anchor}`;
                    return (
                      <li key={anchorLabel}>
                        <span className="mono">{anchorLabel}</span>
                        <span className="muted">
                          {" "}
                          ← 被 {item.referencedBy.join("、")} 引用
                          {item.presentInNew ? "（新文已保留）" : "（新文缺失，请核对）"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {preview.unresolvedWikiLinks.length > 0 ? (
              <div className="stack" role="alert" data-slot="goodloop-wikilink-warnings">
                <div className="action-row">
                  <span className="badge amber">双链提醒</span>
                  <span className="muted">以下双链未在 Goodloop 或 iwalk 公开，发布时将只保留纯文字：</span>
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                  {preview.unresolvedWikiLinks.map((link, idx) => (
                    <li key={`${link.targetSlug}-${idx}`}>
                      <span className="mono">{link.raw}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {showDiff ? (
              <details open data-slot="goodloop-diff">
                <summary className="muted" style={{ cursor: "pointer", fontSize: 13 }}>
                  新旧内容对比（{preview.doc} · +{preview.diff.addedCount} / -{preview.diff.removedCount}）
                </summary>
                <div className="diff-view" style={{ marginTop: 8, maxHeight: 240, overflowY: "auto" }}>
                  <table className="diff-table">
                    <tbody>
                      {preview.diff.lines.map((line, idx) => (
                        <tr
                          key={idx}
                          className={
                            line.type === "added"
                              ? "diff-added"
                              : line.type === "removed"
                                ? "diff-removed"
                                : "diff-unchanged"
                          }
                        >
                          <td className="diff-line-no">
                            {line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
                          </td>
                          <td>{line.text || " "}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            ) : (
              <details data-slot="goodloop-markdown-preview">
                <summary className="muted" style={{ cursor: "pointer", fontSize: 13 }}>
                  预览转换后的 Markdown（docs/{preview.doc}.md）
                </summary>
                <pre className="runtime-pre" style={{ marginTop: 8 }}>
                  {preview.markdown}
                </pre>
              </details>
            )}
          </div>
        ) : null}

        {previewError || errorMessage ? (
          <p className="error-text" role="alert" style={{ margin: 0 }}>
            {errorMessage ?? previewError}
          </p>
        ) : null}

        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canConfirm}
            onClick={handleConfirm}
          >
            {submitting ? "推送中…" : mode === "replace" ? "确认替换并发布" : "确认发到 Goodloop"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
