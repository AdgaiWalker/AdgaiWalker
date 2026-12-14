/**
 * Milkdown Crepe 富媒体所见即所得增强插件：
 * 1) 接管 image-block NodeView：
 *    - 图片：左右双边拖拽手柄等比缩放（25%～100%，绝不裁切，双击还原），写入标准 `#scale=` 片段与前台 1:1 同步；
 *    - 本地/R2 视频：直接渲染可播放原生 `<video controls>` + 左右边缘拖拽缩放 + 内联图注；
 * 2) 独立行外链视频（Bilibili / YouTube）实时视觉卡片：
 *    - 在编辑器内直接呈现 16:9 交互视频卡片（可点击原地「预览播放」挂载播放器），同样支持左右拖拉调尺寸与一键移除。
 */
import type { Editor } from "@milkdown/kit/core";
import { imageBlockConfig, imageBlockSchema } from "@milkdown/kit/component/image-block";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $ctx, $prose, $view } from "@milkdown/kit/utils";
import {
  formatMediaDuration,
  formatMediaUrl,
  isSafeMediaUrl,
  parseExternalVideoUrl,
  parseMediaUrl,
  type ExternalVideoEmbed,
} from "@walker/shared";
import { resolveMediaPreviewUrl } from "../../api/media";

const EXTERNAL_VIDEO_PLUGIN_KEY = new PluginKey("walker-external-video-preview");
const TRAILING_PARAGRAPH_PLUGIN_KEY = new PluginKey("walker-trailing-paragraph");
const MAX_POSTER_EDGE = 1280;

export interface WalkerMediaFeatureConfig {
  onUploadPoster?: (blob: Blob) => Promise<string>;
}

export const walkerMediaFeatureConfig = $ctx<WalkerMediaFeatureConfig, "walkerMediaFeatureConfig">(
  {},
  "walkerMediaFeatureConfig",
);

function attachEdgeResizeHandles(options: {
  frameEl: HTMLElement;
  containerEl: HTMLElement;
  minPct: number;
  getCurrentPct: () => number;
  onCommitPct: (pct: number) => void;
}): { updateSizeText: (pct: number) => void } {
  const { frameEl, containerEl, minPct, getCurrentPct, onCommitPct } = options;

  const sizePill = document.createElement("span");
  sizePill.className = "walker-media-size-pill tabular-nums";
  sizePill.setAttribute("aria-hidden", "true");
  sizePill.textContent = `${getCurrentPct()}%`;
  frameEl.appendChild(sizePill);

  const createHandle = (side: "left" | "right") => {
    const handle = document.createElement("div");
    handle.className = `walker-media-handle walker-media-handle-${side}`;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", side === "left" ? "拖动左侧边缘调整宽度" : "拖动右侧边缘调整宽度");
    handle.title = "拖动调整大小 · 双击还原 100%";

    const bar = document.createElement("span");
    bar.className = "walker-media-handle-bar";
    handle.appendChild(bar);

    let dragging = false;
    let startX = 0;
    let startWidth = 0;
    let containerWidth = 1;
    let livePct = getCurrentPct();

    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      startX = e.clientX;
      startWidth = frameEl.getBoundingClientRect().width;
      containerWidth = Math.max(220, containerEl.getBoundingClientRect().width);
      livePct = getCurrentPct();
      sizePill.textContent = `${livePct}%`;
      frameEl.classList.add("is-resizing");
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        // jsdom 或不支持指针捕获环境忽略
      }
    });

    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      const dx = e.clientX - startX;
      // 居中块：单边拖 dx 等价于总宽度变化 2*dx
      const nextWidth = startWidth + (side === "right" ? dx * 2 : -dx * 2);
      let nextPct = Math.round((nextWidth / containerWidth) * 100);
      nextPct = Math.min(100, Math.max(minPct, nextPct));
      if (nextPct >= 97) nextPct = 100;
      else if (Math.abs(nextPct - 50) <= 1) nextPct = 50;
      livePct = nextPct;
      frameEl.style.width = `${nextPct}%`;
      sizePill.textContent = `${nextPct}%`;
    });

    const finishDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      e.preventDefault();
      e.stopPropagation();
      frameEl.classList.remove("is-resizing");
      try {
        if (handle.hasPointerCapture(e.pointerId)) {
          handle.releasePointerCapture(e.pointerId);
        }
      } catch {
        // 忽略释放异常
      }
      onCommitPct(livePct);
    };

    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
    handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      frameEl.style.width = "100%";
      sizePill.textContent = "100%";
      onCommitPct(100);
    });

    frameEl.appendChild(handle);
  };

  createHandle("left");
  createHandle("right");

  return {
    updateSizeText: (pct: number) => {
      sizePill.textContent = `${pct}%`;
    },
  };
}

function buildScaledMediaSrc(rawSrc: string, pct: number): string {
  const parsed = parseMediaUrl(rawSrc);
  return formatMediaUrl(parsed.cleanUrl, {
    width: parsed.width,
    height: parsed.height,
    duration: parsed.duration,
    poster: parsed.poster,
    scale: pct < 100 ? pct : undefined,
  });
}

function buildPosterUpdatedSrc(rawSrc: string, posterUrl: string): string {
  const parsed = parseMediaUrl(rawSrc);
  return formatMediaUrl(parsed.cleanUrl, {
    width: parsed.width,
    height: parsed.height,
    duration: parsed.duration,
    poster: posterUrl,
    scale: parsed.scale,
  });
}

function captureCurrentVideoFrame(videoEl: HTMLVideoElement): Promise<Blob | null> {
  const w = videoEl.videoWidth;
  const h = videoEl.videoHeight;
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
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else canvas.toBlob((jpg) => resolve(jpg), "image/jpeg", 0.86);
    }, "image/webp", 0.82);
  });
}

/** 替换 Milkdown 内置裁切式图片块：支持图片/视频等比边缘缩放、原位播放视频、当前帧设为封面与内联图注。 */
export const walkerMediaBlockView = $view(imageBlockSchema.node, (ctx) => {
  return (initialNode, view, getPos) => {
    const config = ctx.get(imageBlockConfig.key);
    const featureCfg = ctx.get(walkerMediaFeatureConfig.key);
    let currentNode = initialNode;
    let disposed = false;

    const dom = document.createElement("figure");
    dom.className = "walker-media-block";
    dom.contentEditable = "false";

    const commitAttr = (patch: Record<string, unknown>) => {
      if (!view.editable || disposed) return;
      const pos = getPos();
      if (pos == null) return;
      const node = view.state.doc.nodeAt(pos);
      if (!node || node.type !== initialNode.type) return;
      let tr = view.state.tr;
      for (const [key, val] of Object.entries(patch)) {
        if (node.attrs[key] !== val) {
          tr = tr.setNodeAttribute(pos, key, val);
        }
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

    // 状态 A：空媒体占位块（通过 /image 插入）
    if (!initialSrc) {
      dom.classList.add("is-empty");
      const box = document.createElement("div");
      box.className = "walker-media-empty";

      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "btn btn-primary";
      uploadBtn.textContent = "上传图片或视频";

      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = "image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime";
      fileInput.className = "sr-only-input";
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

      const urlInput = document.createElement("input");
      urlInput.type = "url";
      urlInput.className = "walker-media-url-input";
      urlInput.placeholder = "或粘贴图片 / 视频链接后按回车…";
      const confirmUrl = () => {
        const next = urlInput.value.trim();
        if (!next || !isSafeMediaUrl(next)) return;
        commitAttr({ src: next, ratio: 1 });
      };
      urlInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          confirmUrl();
        }
      });

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "btn";
      confirmBtn.textContent = "确认";
      confirmBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        confirmUrl();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-ghost";
      delBtn.textContent = "移除";
      delBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeSelf();
      });

      box.append(uploadBtn, fileInput, urlInput, confirmBtn, delBtn);
      dom.appendChild(box);

      return {
        dom,
        update: (updatedNode) => {
          if (updatedNode.type !== initialNode.type) return false;
          if (String(updatedNode.attrs.src ?? "").trim()) return false;
          currentNode = updatedNode;
          return true;
        },
        stopEvent: (e) => {
          const target = e.target as HTMLElement | null;
          return Boolean(target && (target.closest("input") || target.closest("button")));
        },
        selectNode: () => dom.classList.add("selected"),
        deselectNode: () => dom.classList.remove("selected"),
        destroy: () => {
          disposed = true;
          dom.remove();
        },
      };
    }

    // 状态 B & C：已加载图片或本地/R2 视频
    const parsedInitial = parseMediaUrl(initialSrc);
    const renderedKind = parsedInitial.kind;
    const renderedCleanUrl = parsedInitial.cleanUrl;
    dom.classList.add(renderedKind === "video" ? "is-video" : "is-image");

    const frame = document.createElement("div");
    frame.className = "walker-media-frame";
    const initialScale = parsedInitial.scale ?? 100;
    frame.style.width = `${initialScale}%`;

    // 悬停轻工具条：仅包含按需的「还原 100%」与「删除」
    const toolbar = document.createElement("div");
    toolbar.className = "walker-media-actions";

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "walker-media-action-btn";
    resetBtn.textContent = "还原 100%";
    resetBtn.hidden = initialScale >= 100;
    resetBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const nextSrc = buildScaledMediaSrc(String(currentNode.attrs.src ?? ""), 100);
      frame.style.width = "100%";
      resetBtn.hidden = true;
      commitAttr({ src: nextSrc, ratio: 1 });
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "walker-media-action-btn is-danger";
    deleteBtn.textContent = "删除";
    deleteBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeSelf();
    });

    toolbar.append(resetBtn, deleteBtn);

    if (renderedKind === "video") {
      const videoWrap = document.createElement("div");
      videoWrap.className = "walker-media-video-wrap";
      if (parsedInitial.width && parsedInitial.height) {
        videoWrap.style.aspectRatio = `${parsedInitial.width} / ${parsedInitial.height}`;
      }

      const videoEl = document.createElement("video");
      videoEl.className = "walker-media-video";
      videoEl.controls = true;
      videoEl.playsInline = true;
      videoEl.preload = "metadata";
      videoEl.crossOrigin = "anonymous";
      videoEl.src = parsedInitial.cleanUrl;
      if (parsedInitial.poster) {
        void resolveMediaPreviewUrl(parsedInitial.poster).then((resolvedPoster) => {
          if (!disposed) videoEl.poster = resolvedPoster;
        });
      }

      if (featureCfg.onUploadPoster) {
        const posterBtn = document.createElement("button");
        posterBtn.type = "button";
        posterBtn.className = "walker-media-action-btn";
        posterBtn.textContent = "设为封面";
        posterBtn.title = "把视频当前停留画面截取为封面图";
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
              const nextSrc = buildPosterUpdatedSrc(String(currentNode.attrs.src ?? ""), posterUrl);
              commitAttr({ src: nextSrc, ratio: 1 });
              posterBtn.textContent = "已设封面";
              setTimeout(() => {
                if (!disposed) {
                  posterBtn.disabled = false;
                  posterBtn.textContent = "设为封面";
                }
              }, 1600);
            })
            .catch(() => {
              if (!disposed) {
                posterBtn.disabled = false;
                posterBtn.textContent = "设为封面";
              }
            });
        });
        toolbar.insertBefore(posterBtn, resetBtn);
      }

      const badge = document.createElement("span");
      badge.className = "walker-media-video-badge tabular-nums";
      badge.textContent = parsedInitial.duration
        ? `视频 · ${formatMediaDuration(parsedInitial.duration)}`
        : "视频";

      videoEl.addEventListener("play", () => badge.classList.add("is-hidden"));
      videoEl.addEventListener("ended", () => badge.classList.remove("is-hidden"));

      videoWrap.append(videoEl, badge);
      frame.append(videoWrap, toolbar);
    } else {
      const imgEl = document.createElement("img");
      imgEl.className = "walker-media-img";
      imgEl.alt = String(initialNode.attrs.caption || initialNode.attrs.alt || "");
      imgEl.draggable = false;
      void resolveMediaPreviewUrl(initialSrc).then((resolved) => {
        if (!disposed) imgEl.src = resolved;
      });
      frame.append(imgEl, toolbar);
    }

    const resizeCtrl = attachEdgeResizeHandles({
      frameEl: frame,
      containerEl: dom,
      minPct: renderedKind === "video" ? 30 : 25,
      getCurrentPct: () => parseMediaUrl(String(currentNode.attrs.src ?? "")).scale ?? 100,
      onCommitPct: (pct) => {
        const nextSrc = buildScaledMediaSrc(String(currentNode.attrs.src ?? ""), pct);
        resetBtn.hidden = pct >= 100;
        commitAttr({ src: nextSrc, ratio: 1 });
      },
    });

    const captionInput = document.createElement("input");
    captionInput.type = "text";
    captionInput.className = "walker-media-caption";
    captionInput.placeholder = renderedKind === "video" ? "添加视频说明（可选）" : "添加图注说明（可选）";
    captionInput.value = String(initialNode.attrs.caption || initialNode.attrs.alt || "");
    captionInput.readOnly = !view.editable;
    captionInput.addEventListener("input", () => {
      const nextCaption = captionInput.value;
      commitAttr({ caption: nextCaption, alt: nextCaption });
    });
    captionInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const pos = getPos();
        captionInput.blur();
        if (pos != null) {
          const node = view.state.doc.nodeAt(pos);
          if (node && focusParagraphAfterPos(view, pos + node.nodeSize)) return;
        }
        view.focus();
      }
    });

    dom.append(frame, captionInput);

    return {
      dom,
      update: (updatedNode) => {
        if (updatedNode.type !== initialNode.type) return false;
        const nextSrc = String(updatedNode.attrs.src ?? "").trim();
        if (!nextSrc) return false;
        const parsedNext = parseMediaUrl(nextSrc);
        if (parsedNext.kind !== renderedKind || parsedNext.cleanUrl !== renderedCleanUrl) {
          return false;
        }
        currentNode = updatedNode;
        const nextScale = parsedNext.scale ?? 100;
        if (!frame.classList.contains("is-resizing")) {
          frame.style.width = `${nextScale}%`;
        }
        resizeCtrl.updateSizeText(nextScale);
        resetBtn.hidden = nextScale >= 100;
        const nextCaption = String(updatedNode.attrs.caption || updatedNode.attrs.alt || "");
        if (document.activeElement !== captionInput && captionInput.value !== nextCaption) {
          captionInput.value = nextCaption;
        }
        captionInput.readOnly = !view.editable;
        return true;
      },
      stopEvent: (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return false;
        if (
          target.closest("input") ||
          target.closest("button") ||
          target.closest("video") ||
          target.closest(".walker-media-handle")
        ) {
          return true;
        }
        return false;
      },
      selectNode: () => dom.classList.add("selected"),
      deselectNode: () => dom.classList.remove("selected"),
      destroy: () => {
        disposed = true;
        dom.remove();
      },
    };
  };
});

function extractStandaloneExternalVideo(node: ProseMirrorNode): { embed: ExternalVideoEmbed; rawUrl: string } | null {
  if (node.type.name !== "paragraph" || node.childCount === 0) return null;
  const text = node.textContent.trim();
  if (!text || /\s/.test(text)) return null;

  let href = "";
  let allSameLinkOrText = true;
  node.forEach((child) => {
    if (!child.isText) {
      allSameLinkOrText = false;
      return;
    }
    const linkMark = child.marks.find((m) => m.type.name === "link");
    if (linkMark && typeof linkMark.attrs.href === "string") {
      if (!href) href = linkMark.attrs.href;
      else if (href !== linkMark.attrs.href) allSameLinkOrText = false;
    }
  });
  if (!allSameLinkOrText) return null;

  const candidate = href || text;
  if (!candidate.startsWith("http://") && !candidate.startsWith("https://")) return null;
  const embed = parseExternalVideoUrl(candidate);
  if (!embed) return null;
  return { embed, rawUrl: candidate };
}

function updateExternalVideoParagraphScale(
  view: EditorView,
  getPos: () => number | undefined,
  embed: ExternalVideoEmbed,
  pct: number,
): void {
  if (!view.editable) return;
  const pos = getPos();
  if (pos == null) return;
  // widget 插在段落末尾（pos + nodeSize），所以对应段落就在 pos 前面
  const resolved = view.state.doc.resolve(pos);
  const para = resolved.nodeBefore;
  if (!para || para.type.name !== "paragraph") return;
  const paraStart = pos - para.nodeSize;
  const nextUrl = pct < 100 ? `${embed.watchUrl}#scale=${pct}` : embed.watchUrl;
  const linkType = view.state.schema.marks.link;
  const textNode = linkType
    ? view.state.schema.text(nextUrl, [linkType.create({ href: nextUrl })])
    : view.state.schema.text(nextUrl);
  const tr = view.state.tr.replaceWith(paraStart + 1, paraStart + para.nodeSize - 1, textNode);
  view.dispatch(tr);
}

function deleteExternalVideoParagraph(view: EditorView, getPos: () => number | undefined): void {
  if (!view.editable) return;
  const pos = getPos();
  if (pos == null) return;
  const resolved = view.state.doc.resolve(pos);
  const para = resolved.nodeBefore;
  if (!para || para.type.name !== "paragraph") return;
  const paraStart = pos - para.nodeSize;
  view.dispatch(view.state.tr.delete(paraStart, pos));
  view.focus();
}

function createExternalVideoWidget(
  embed: ExternalVideoEmbed,
  view: EditorView,
  getPos: () => number | undefined,
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "walker-embed-card-wrap";
  wrap.contentEditable = "false";

  const scale = embed.scale ?? 100;
  const frame = document.createElement("div");
  frame.className = "walker-media-frame walker-embed-frame-box";
  frame.style.width = `${scale}%`;

  const providerName = embed.provider === "bilibili" ? "Bilibili" : "YouTube";
  const stage = document.createElement("div");
  stage.className = "walker-embed-stage";

  if (embed.posterUrl) {
    const poster = document.createElement("img");
    poster.className = "walker-embed-poster";
    poster.src = embed.posterUrl;
    poster.alt = `${providerName} ${embed.id}`;
    poster.draggable = false;
    stage.appendChild(poster);
  }

  const playTrigger = document.createElement("button");
  playTrigger.type = "button";
  playTrigger.className = "walker-embed-play-btn";
  playTrigger.setAttribute("aria-label", `预览播放 ${providerName} 视频 ${embed.id}`);

  const glyph = document.createElement("span");
  glyph.className = "walker-embed-play-glyph";
  glyph.setAttribute("aria-hidden", "true");

  const label = document.createElement("span");
  label.className = "walker-embed-play-label";
  label.textContent = `预览播放 · ${providerName} (${embed.id})`;

  playTrigger.append(glyph, label);
  playTrigger.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const iframe = document.createElement("iframe");
    iframe.className = "walker-embed-iframe";
    iframe.src = embed.embedUrl;
    iframe.title = `${providerName} ${embed.id}`;
    iframe.allow = "fullscreen; picture-in-picture; encrypted-media";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    stage.replaceChildren(iframe);
  });

  stage.appendChild(playTrigger);

  const toolbar = document.createElement("div");
  toolbar.className = "walker-media-actions";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "walker-media-action-btn";
  resetBtn.textContent = "还原 100%";
  resetBtn.hidden = scale >= 100;
  resetBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    updateExternalVideoParagraphScale(view, getPos, embed, 100);
  });

  const openLink = document.createElement("a");
  openLink.className = "walker-media-action-btn";
  openLink.href = embed.watchUrl;
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";
  openLink.textContent = "原页 ↗";

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "walker-media-action-btn is-danger";
  deleteBtn.textContent = "删除";
  deleteBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    deleteExternalVideoParagraph(view, getPos);
  });

  toolbar.append(resetBtn, openLink, deleteBtn);
  frame.append(stage, toolbar);

  attachEdgeResizeHandles({
    frameEl: frame,
    containerEl: wrap,
    minPct: 35,
    getCurrentPct: () => scale,
    onCommitPct: (pct) => {
      updateExternalVideoParagraphScale(view, getPos, embed, pct);
    },
  });

  wrap.appendChild(frame);
  return wrap;
}

function buildExternalVideoDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.forEach((node, offset) => {
    const found = extractStandaloneExternalVideo(node);
    if (!found) return;
    const { embed } = found;
    decorations.push(
      Decoration.node(offset, offset + node.nodeSize, {
        class: "walker-embed-source-line",
      }),
    );
    decorations.push(
      Decoration.widget(
        offset + node.nodeSize,
        (view, getPos) => createExternalVideoWidget(embed, view, getPos),
        {
          side: -1,
          key: `ext-video:${embed.provider}:${embed.id}:${embed.scale ?? 100}`,
          stopEvent: () => true,
        },
      ),
    );
  });
  return DecorationSet.create(doc, decorations);
}

/** 独立行 Bilibili / YouTube 链接实时视觉卡片插件（保留纯标准 Markdown 源文本）。 */
export const walkerExternalVideoPlugin = $prose(
  () =>
    new Plugin({
      key: EXTERNAL_VIDEO_PLUGIN_KEY,
      state: {
        init: (_config, state) => buildExternalVideoDecorations(state.doc),
        apply: (tr, prev, _oldState, newState) =>
          tr.docChanged ? buildExternalVideoDecorations(newState.doc) : prev,
      },
      props: {
        decorations(state) {
          return this.getState(state);
        },
      },
    }),
);

function needsTrailingParagraph(doc: ProseMirrorNode): boolean {
  const last = doc.lastChild;
  if (!last) return false;
  if (last.type.name === "image-block") return true;
  if (extractStandaloneExternalVideo(last)) return true;
  return false;
}

/** 将光标移到指定位置之后的正文段落；若后面紧邻不是段落则自动补一个空段落。 */
export function focusParagraphAfterPos(view: EditorView, afterPos: number): boolean {
  const paragraphType = view.state.schema.nodes.paragraph;
  if (!paragraphType || !view.editable) return false;
  let { tr } = view.state;
  const nextNode = tr.doc.nodeAt(afterPos);
  if (nextNode && nextNode.type.name === "paragraph") {
    tr = tr.setSelection(TextSelection.create(tr.doc, afterPos + 1));
  } else {
    tr = tr.insert(afterPos, paragraphType.create());
    tr = tr.setSelection(TextSelection.create(tr.doc, afterPos + 1));
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

/** 立即补齐文末空段落（用于首次打开纯视频/纯图片文章以及点击文末留白）。 */
export function ensureTrailingParagraph(view: EditorView): boolean {
  if (!view.editable || !needsTrailingParagraph(view.state.doc)) return false;
  const paragraphType = view.state.schema.nodes.paragraph;
  if (!paragraphType) return false;
  const tr = view.state.tr
    .insert(view.state.doc.content.size, paragraphType.create())
    .setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}

/**
 * 文末媒体续写护栏：
 * 1) 首次打开纯视频/纯图片文章及每次编辑后，自动保持文末有一个可点击打字的空段落；
 * 2) 当用户选中视频/图片块后按 Enter、↓ 或直接输入文字/中文输入法，自动把光标落到视频下方段落继续打字，绝不意外覆盖删掉视频（删除仍用 Backspace/Delete 或「删除」按钮）。
 */
export const walkerTrailingParagraphPlugin = $prose(
  () =>
    new Plugin({
      key: TRAILING_PARAGRAPH_PLUGIN_KEY,
      view: (editorView) => {
        const sync = () => {
          if (!editorView.isDestroyed) ensureTrailingParagraph(editorView);
        };
        queueMicrotask(sync);
        return {
          update: () => {
            if (needsTrailingParagraph(editorView.state.doc)) {
              queueMicrotask(sync);
            }
          },
        };
      },
      appendTransaction: (_transactions, _oldState, newState) => {
        const paragraphType = newState.schema.nodes.paragraph;
        if (!paragraphType || !needsTrailingParagraph(newState.doc)) return null;
        return newState.tr
          .insert(newState.doc.content.size, paragraphType.create())
          .setMeta("addToHistory", false);
      },
      props: {
        handleKeyDown(view, event) {
          const sel = view.state.selection;
          if (!(sel instanceof NodeSelection) || sel.node.type.name !== "image-block") return false;
          if (event.key === "Enter" || event.key === "ArrowDown") {
            event.preventDefault();
            return focusParagraphAfterPos(view, sel.to);
          }
          // 选中视频/图片时直接打字（含中文输入法 Process 键）：将光标落到媒体下方段落，避免把刚上传的视频覆盖删掉
          if (
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            (event.key.length === 1 || event.key === "Process")
          ) {
            focusParagraphAfterPos(view, sel.to);
            return false;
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

/** CrepeBuilder 扩展特性：在 imageBlock 之后注册，接管图片/视频块视图并挂载外链视频实时预览卡片。 */
export function walkerMediaFeature(editor: Editor, config?: WalkerMediaFeatureConfig): void {
  editor
    .use(walkerMediaFeatureConfig)
    .config((ctx) => {
      if (config) ctx.set(walkerMediaFeatureConfig.key, config);
    })
    .use(walkerMediaBlockView)
    .use(walkerExternalVideoPlugin)
    .use(walkerTrailingParagraphPlugin);
}
