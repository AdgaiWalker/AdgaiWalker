/**
 * 独立行 Bilibili / YouTube 链接实时视觉卡片插件（保留纯标准 Markdown 源文本）。
 */
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { parseExternalVideoUrl, type ExternalVideoEmbed } from "@walker/shared/media";
import { attachEdgeResizeHandles, el } from "./milkdown-media-resize";

const EXTERNAL_VIDEO_PLUGIN_KEY = new PluginKey("walker-external-video-preview");

export function extractStandaloneExternalVideo(
  node: ProseMirrorNode,
): { embed: ExternalVideoEmbed; rawUrl: string } | null {
  if (node.type.name !== "paragraph" || node.childCount === 0) return null;
  const text = node.textContent.trim();
  if (!text || /\s/.test(text)) return null;

  let href = "";
  let valid = true;
  node.forEach((child) => {
    if (!child.isText) {
      valid = false;
      return;
    }
    const linkMark = child.marks.find((m) => m.type.name === "link");
    if (linkMark && typeof linkMark.attrs.href === "string") {
      if (!href) href = linkMark.attrs.href;
      else if (href !== linkMark.attrs.href) valid = false;
    }
  });
  if (!valid) return null;

  const candidate = href || text;
  if (!candidate.startsWith("http://") && !candidate.startsWith("https://")) return null;
  const embed = parseExternalVideoUrl(candidate);
  return embed ? { embed, rawUrl: candidate } : null;
}

function resolveWidgetParagraph(view: EditorView, getPos: () => number | undefined) {
  const pos = getPos();
  if (pos == null) return null;
  const para = view.state.doc.resolve(pos).nodeBefore;
  if (!para || para.type.name !== "paragraph") return null;
  return { pos, para, paraStart: pos - para.nodeSize };
}

function updateExternalVideoScale(
  view: EditorView,
  getPos: () => number | undefined,
  embed: ExternalVideoEmbed,
  pct: number,
): void {
  if (!view.editable) return;
  const target = resolveWidgetParagraph(view, getPos);
  if (!target) return;
  const nextUrl = pct < 100 ? `${embed.watchUrl}#scale=${pct}` : embed.watchUrl;
  const linkType = view.state.schema.marks.link;
  const textNode = linkType
    ? view.state.schema.text(nextUrl, [linkType.create({ href: nextUrl })])
    : view.state.schema.text(nextUrl);
  view.dispatch(view.state.tr.replaceWith(target.paraStart + 1, target.paraStart + target.para.nodeSize - 1, textNode));
}

function deleteExternalVideo(view: EditorView, getPos: () => number | undefined): void {
  if (!view.editable) return;
  const target = resolveWidgetParagraph(view, getPos);
  if (!target) return;
  view.dispatch(view.state.tr.delete(target.paraStart, target.pos));
  view.focus();
}

function createExternalVideoWidget(
  embed: ExternalVideoEmbed,
  view: EditorView,
  getPos: () => number | undefined,
): HTMLElement {
  const scale = embed.scale ?? 100;
  const providerName = embed.provider === "bilibili" ? "Bilibili" : "YouTube";
  const stage = el("div", { className: "walker-embed-stage" });

  if (embed.posterUrl) {
    const poster = el("img", {
      className: "walker-embed-poster",
      attrs: { src: embed.posterUrl, alt: `${providerName} ${embed.id}` },
    });
    poster.draggable = false;
    stage.appendChild(poster);
  }

  const playTrigger = el(
    "button",
    {
      className: "walker-embed-play-btn",
      attrs: { type: "button", "aria-label": `预览播放 ${providerName} 视频 ${embed.id}` },
    },
    el("span", { className: "walker-embed-play-glyph", attrs: { "aria-hidden": "true" } }),
    el("span", { className: "walker-embed-play-label", text: `预览播放 · ${providerName} (${embed.id})` }),
  );
  playTrigger.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const iframe = el("iframe", {
      className: "walker-embed-iframe",
      attrs: {
        src: embed.embedUrl,
        title: `${providerName} ${embed.id}`,
        allow: "fullscreen; picture-in-picture; encrypted-media",
      },
    });
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    stage.replaceChildren(iframe);
  });
  stage.appendChild(playTrigger);

  const resetBtn = el("button", { className: "walker-media-action-btn", text: "还原 100%", attrs: { type: "button" } });
  resetBtn.hidden = scale >= 100;
  resetBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    updateExternalVideoScale(view, getPos, embed, 100);
  });

  const openLink = el("a", {
    className: "walker-media-action-btn",
    text: "原页 ↗",
    attrs: { href: embed.watchUrl, target: "_blank", rel: "noopener noreferrer" },
  });

  const deleteBtn = el("button", {
    className: "walker-media-action-btn is-danger",
    text: "删除",
    attrs: { type: "button" },
  });
  deleteBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    deleteExternalVideo(view, getPos);
  });

  const frame = el(
    "div",
    { className: "walker-media-frame walker-embed-frame-box" },
    stage,
    el("div", { className: "walker-media-actions" }, resetBtn, openLink, deleteBtn),
  );
  frame.style.width = `${scale}%`;

  const wrap = el("div", { className: "walker-embed-card-wrap" }, frame);
  wrap.contentEditable = "false";

  attachEdgeResizeHandles({
    frameEl: frame,
    containerEl: wrap,
    minPct: 35,
    getCurrentPct: () => scale,
    onCommitPct: (pct) => updateExternalVideoScale(view, getPos, embed, pct),
  });
  return wrap;
}

function buildExternalVideoDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.forEach((node, offset) => {
    const found = extractStandaloneExternalVideo(node);
    if (!found) return;
    const { embed } = found;
    decorations.push(Decoration.node(offset, offset + node.nodeSize, { class: "walker-embed-source-line" }));
    decorations.push(
      Decoration.widget(offset + node.nodeSize, (view, getPos) => createExternalVideoWidget(embed, view, getPos), {
        side: -1,
        key: `ext-video:${embed.provider}:${embed.id}:${embed.scale ?? 100}`,
        stopEvent: () => true,
      }),
    );
  });
  return DecorationSet.create(doc, decorations);
}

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
