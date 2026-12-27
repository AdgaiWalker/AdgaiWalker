/**
 * Milkdown Crepe 富媒体块视图与文末续写护栏：
 * - 接管 image-block：图片/视频等比边缘缩放、原位播放视频、当前帧设为封面、内联图注；
 * - 组合外链视频卡片（milkdown-external-video）与文末空段落防覆盖保护。
 */
import type { Editor } from "@milkdown/kit/core";
import { imageBlockConfig, imageBlockSchema } from "@milkdown/kit/component/image-block";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $ctx, $prose, $view } from "@milkdown/kit/utils";
import { formatMediaDuration, formatMediaUrl, isSafeMediaUrl, parseMediaUrl } from "@walker/shared/media";
import { resolveMediaPreviewUrl } from "../../api/media";
import { extractStandaloneExternalVideo, walkerExternalVideoPlugin } from "./milkdown-external-video";
import { attachEdgeResizeHandles, el } from "./milkdown-media-resize";

const TRAILING_PARAGRAPH_PLUGIN_KEY = new PluginKey("walker-trailing-paragraph");
const MAX_POSTER_EDGE = 1280;

export interface WalkerMediaFeatureConfig {
  onUploadPoster?: (blob: Blob) => Promise<string>;
}

export const walkerMediaFeatureConfig = $ctx<WalkerMediaFeatureConfig, "walkerMediaFeatureConfig">(
  {},
  "walkerMediaFeatureConfig",
);

function updateMediaFragment(rawSrc: string, patch: { scale?: number | null; poster?: string }): string {
  const parsed = parseMediaUrl(rawSrc);
  return formatMediaUrl(parsed.cleanUrl, {
    width: parsed.width,
    height: parsed.height,
    duration: parsed.duration,
    poster: patch.poster ?? parsed.poster,
    scale: patch.scale === undefined ? parsed.scale : patch.scale && patch.scale < 100 ? patch.scale : undefined,
  });
}

function captureCurrentVideoFrame(videoEl: HTMLVideoElement): Promise<Blob | null> {
  const { videoWidth: w, videoHeight: h } = videoEl;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, MAX_POSTER_EDGE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(16, Math.round(w * scale));
  canvas.height = Math.max(16, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  try {
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : canvas.toBlob((jpg) => resolve(jpg), "image/jpeg", 0.86)),
      "image/webp",
      0.82,
    );
  });
}

function needsTrailingParagraph(doc: ProseMirrorNode): boolean {
  const last = doc.lastChild;
  return Boolean(last && (last.type.name === "image-block" || extractStandaloneExternalVideo(last)));
}

/** 将光标移到指定位置之后的正文段落；若后面紧邻不是段落则自动补一个空段落。 */
export function focusParagraphAfterPos(view: EditorView, afterPos: number): boolean {
  const paragraphType = view.state.schema.nodes.paragraph;
  if (!paragraphType || !view.editable) return false;
  let { tr } = view.state;
  const nextNode = tr.doc.nodeAt(afterPos);
  if (!nextNode || nextNode.type.name !== "paragraph") {
    tr = tr.insert(afterPos, paragraphType.create());
  }
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, afterPos + 1)).scrollIntoView());
  view.focus();
  return true;
}

/** 立即补齐文末空段落（用于首次打开纯视频/纯图片文章以及点击文末留白）。 */
export function ensureTrailingParagraph(view: EditorView): boolean {
  if (!view.editable || !needsTrailingParagraph(view.state.doc)) return false;
  const paragraphType = view.state.schema.nodes.paragraph;
  if (!paragraphType) return false;
  view.dispatch(view.state.tr.insert(view.state.doc.content.size, paragraphType.create()).setMeta("addToHistory", false));
  return true;
}

export const walkerMediaBlockView = $view(imageBlockSchema.node, (ctx) => {
  return (initialNode, view, getPos) => {
    const config = ctx.get(imageBlockConfig.key);
    const featureCfg = ctx.get(walkerMediaFeatureConfig.key);
    let currentNode = initialNode;
    let disposed = false;

    const dom = el("figure", { className: "walker-media-block" });
    dom.contentEditable = "false";

    const commitAttr = (patch: Record<string, unknown>) => {
      if (!view.editable || disposed) return;
      const pos = getPos();
      if (pos == null) return;
      const node = view.state.doc.nodeAt(pos);
      if (!node || node.type !== initialNode.type) return;
      let { tr } = view.state;
      for (const [k, v] of Object.entries(patch)) {
        if (node.attrs[k] !== v) tr = tr.setNodeAttribute(pos, k, v);
      }
      if (tr.docChanged) view.dispatch(tr);
    };

    const removeSelf = () => {
      if (!view.editable || disposed) return;
      const pos = getPos();
      if (pos == null) return;
      const node = view.state.doc.nodeAt(pos);
      if (!node) return;
      view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
      view.focus();
    };

    const initialSrc = String(initialNode.attrs.src ?? "").trim();

    // 空媒体占位块（通过 /image 插入）
    if (!initialSrc) {
      dom.classList.add("is-empty");
      const uploadBtn = el("button", { className: "btn btn-primary", text: "上传图片或视频", attrs: { type: "button" } });
      const fileInput = el("input", {
        className: "sr-only-input",
        attrs: { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime" },
      });
      fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        fileInput.value = "";
        if (!file || !config.onUpload) return;
        uploadBtn.disabled = true;
        uploadBtn.textContent = "上传中…";
        void Promise.resolve(config.onUpload(file))
          .then((uploadedUrl) => {
            if (uploadedUrl) commitAttr({ src: uploadedUrl, ratio: 1 });
          })
          .catch(() => {
            uploadBtn.disabled = false;
            uploadBtn.textContent = "上传图片或视频";
          });
      });
      uploadBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        fileInput.click();
      });

      const urlInput = el("input", {
        className: "walker-media-url-input",
        attrs: { type: "url", placeholder: "或粘贴图片 / 视频链接后按回车…" },
      });
      const confirmUrl = () => {
        const next = urlInput.value.trim();
        if (next && isSafeMediaUrl(next)) commitAttr({ src: next, ratio: 1 });
      };
      urlInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          confirmUrl();
        }
      });

      const confirmBtn = el("button", { className: "btn", text: "确认", attrs: { type: "button" } });
      confirmBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        confirmUrl();
      });
      const delBtn = el("button", { className: "btn btn-ghost", text: "移除", attrs: { type: "button" } });
      delBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeSelf();
      });

      dom.appendChild(el("div", { className: "walker-media-empty" }, uploadBtn, fileInput, urlInput, confirmBtn, delBtn));
      return {
        dom,
        update: (n) => {
          if (n.type !== initialNode.type || String(n.attrs.src ?? "").trim()) return false;
          currentNode = n;
          return true;
        },
        stopEvent: (e) => Boolean((e.target as HTMLElement | null)?.closest("input, button")),
        selectNode: () => dom.classList.add("selected"),
        deselectNode: () => dom.classList.remove("selected"),
        destroy: () => { disposed = true; dom.remove(); },
      };
    }

    // 已加载图片或本地/R2 视频
    const parsedInitial = parseMediaUrl(initialSrc);
    const renderedKind = parsedInitial.kind;
    const renderedCleanUrl = parsedInitial.cleanUrl;
    const initialScale = parsedInitial.scale ?? 100;
    dom.classList.add(renderedKind === "video" ? "is-video" : "is-image");

    const frame = el("div", { className: "walker-media-frame" });
    frame.style.width = `${initialScale}%`;

    const resetBtn = el("button", { className: "walker-media-action-btn", text: "还原 100%", attrs: { type: "button" } });
    resetBtn.hidden = initialScale >= 100;
    resetBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      frame.style.width = "100%";
      resetBtn.hidden = true;
      commitAttr({ src: updateMediaFragment(String(currentNode.attrs.src ?? ""), { scale: null }), ratio: 1 });
    });

    const deleteBtn = el("button", { className: "walker-media-action-btn is-danger", text: "删除", attrs: { type: "button" } });
    deleteBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeSelf();
    });

    const toolbar = el("div", { className: "walker-media-actions" }, resetBtn, deleteBtn);

    if (renderedKind === "video") {
      const videoWrap = el("div", { className: "walker-media-video-wrap" });
      if (parsedInitial.width && parsedInitial.height) {
        videoWrap.style.aspectRatio = `${parsedInitial.width} / ${parsedInitial.height}`;
      }
      const videoEl = el("video", { className: "walker-media-video" });
      videoEl.controls = true;
      videoEl.playsInline = true;
      videoEl.preload = "metadata";
      videoEl.crossOrigin = "anonymous";
      videoEl.src = parsedInitial.cleanUrl;
      if (parsedInitial.poster) {
        void resolveMediaPreviewUrl(parsedInitial.poster).then((u) => { if (!disposed) videoEl.poster = u; });
      }
      if (featureCfg.onUploadPoster) {
        const posterBtn = el("button", {
          className: "walker-media-action-btn",
          text: "设为封面",
          title: "把视频当前停留画面截取为封面图",
          attrs: { type: "button" },
        });
        posterBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const uploadPoster = featureCfg.onUploadPoster;
          if (!uploadPoster) return;
          posterBtn.disabled = true;
          posterBtn.textContent = "截帧中…";
          void captureCurrentVideoFrame(videoEl)
            .then((blob) => {
              if (!blob) throw new Error("请先播放或拖动进度条加载画面后再截帧");
              return uploadPoster(blob);
            })
            .then((posterUrl) => {
              if (disposed) return;
              videoEl.poster = posterUrl;
              commitAttr({ src: updateMediaFragment(String(currentNode.attrs.src ?? ""), { poster: posterUrl }), ratio: 1 });
              posterBtn.textContent = "已设封面";
              setTimeout(() => {
                if (!disposed) { posterBtn.disabled = false; posterBtn.textContent = "设为封面"; }
              }, 1600);
            })
            .catch(() => {
              if (!disposed) { posterBtn.disabled = false; posterBtn.textContent = "设为封面"; }
            });
        });
        toolbar.insertBefore(posterBtn, resetBtn);
      }
      const badge = el("span", {
        className: "walker-media-video-badge tabular-nums",
        text: parsedInitial.duration ? `视频 · ${formatMediaDuration(parsedInitial.duration)}` : "视频",
      });
      videoEl.addEventListener("play", () => badge.classList.add("is-hidden"));
      videoEl.addEventListener("ended", () => badge.classList.remove("is-hidden"));
      videoWrap.append(videoEl, badge);
      frame.append(videoWrap, toolbar);
    } else {
      const imgEl = el("img", {
        className: "walker-media-img",
        attrs: { alt: String(initialNode.attrs.caption || initialNode.attrs.alt || "") },
      });
      imgEl.draggable = false;
      void resolveMediaPreviewUrl(initialSrc).then((u) => { if (!disposed) imgEl.src = u; });
      frame.append(imgEl, toolbar);
    }

    const resizeCtrl = attachEdgeResizeHandles({
      frameEl: frame,
      containerEl: dom,
      minPct: renderedKind === "video" ? 30 : 25,
      getCurrentPct: () => parseMediaUrl(String(currentNode.attrs.src ?? "")).scale ?? 100,
      onCommitPct: (pct) => {
        resetBtn.hidden = pct >= 100;
        commitAttr({ src: updateMediaFragment(String(currentNode.attrs.src ?? ""), { scale: pct }), ratio: 1 });
      },
    });

    const captionInput = el("input", {
      className: "walker-media-caption",
      attrs: { type: "text", placeholder: renderedKind === "video" ? "添加视频说明（可选）" : "添加图注说明（可选）" },
    });
    captionInput.value = String(initialNode.attrs.caption || initialNode.attrs.alt || "");
    captionInput.readOnly = !view.editable;
    captionInput.addEventListener("input", () => commitAttr({ caption: captionInput.value, alt: captionInput.value }));
    captionInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const pos = getPos();
      captionInput.blur();
      const node = pos != null ? view.state.doc.nodeAt(pos) : null;
      if (!node || !focusParagraphAfterPos(view, pos! + node.nodeSize)) view.focus();
    });

    dom.append(frame, captionInput);
    return {
      dom,
      update: (n) => {
        if (n.type !== initialNode.type) return false;
        const nextSrc = String(n.attrs.src ?? "").trim();
        if (!nextSrc) return false;
        const parsedNext = parseMediaUrl(nextSrc);
        if (parsedNext.kind !== renderedKind || parsedNext.cleanUrl !== renderedCleanUrl) return false;
        currentNode = n;
        const nextScale = parsedNext.scale ?? 100;
        if (!frame.classList.contains("is-resizing")) frame.style.width = `${nextScale}%`;
        resizeCtrl.updateSizeText(nextScale);
        resetBtn.hidden = nextScale >= 100;
        const nextCaption = String(n.attrs.caption || n.attrs.alt || "");
        if (document.activeElement !== captionInput && captionInput.value !== nextCaption) captionInput.value = nextCaption;
        captionInput.readOnly = !view.editable;
        return true;
      },
      stopEvent: (e) => Boolean((e.target as HTMLElement | null)?.closest("input, button, video, .walker-media-handle")),
      selectNode: () => dom.classList.add("selected"),
      deselectNode: () => dom.classList.remove("selected"),
      destroy: () => { disposed = true; dom.remove(); },
    };
  };
});

export const walkerTrailingParagraphPlugin = $prose(
  () =>
    new Plugin({
      key: TRAILING_PARAGRAPH_PLUGIN_KEY,
      view: (editorView) => {
        const sync = () => { if (!editorView.isDestroyed) ensureTrailingParagraph(editorView); };
        queueMicrotask(sync);
        return {
          update: () => { if (needsTrailingParagraph(editorView.state.doc)) queueMicrotask(sync); },
        };
      },
      appendTransaction: (_trs, _oldState, newState) => {
        const paragraphType = newState.schema.nodes.paragraph;
        if (!paragraphType || !needsTrailingParagraph(newState.doc)) return null;
        return newState.tr.insert(newState.doc.content.size, paragraphType.create()).setMeta("addToHistory", false);
      },
      props: {
        handleKeyDown(view, event) {
          const sel = view.state.selection;
          if (!(sel instanceof NodeSelection) || sel.node.type.name !== "image-block") return false;
          if (event.key === "Enter" || event.key === "ArrowDown") {
            event.preventDefault();
            return focusParagraphAfterPos(view, sel.to);
          }
          if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === "Process")) {
            focusParagraphAfterPos(view, sel.to);
          }
          return false;
        },
        handleDOMEvents: {
          compositionstart(view) {
            const sel = view.state.selection;
            if (sel instanceof NodeSelection && sel.node.type.name === "image-block") {
              focusParagraphAfterPos(view, sel.to);
            }
            return false;
          },
        },
      },
    }),
);

export function walkerMediaFeature(editor: Editor, config?: WalkerMediaFeatureConfig): void {
  editor
    .use(walkerMediaFeatureConfig)
    .config((ctx) => { if (config) ctx.set(walkerMediaFeatureConfig.key, config); })
    .use(walkerMediaBlockView)
    .use(walkerExternalVideoPlugin)
    .use(walkerTrailingParagraphPlugin);
}
