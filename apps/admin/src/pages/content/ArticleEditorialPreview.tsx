/**
 * 后台「前台阅读真预览」抽屉：
 * 复用与公开站完全同构的 `enhanceArticleMediaHtml`（含双图并排、#scale= 宽度、可播视频、外链 B站/YouTube 卡片），
 * 支持一键切换桌面（660px）/ 手机（375px）阅读宽度，未发布草稿与本地图片也能实时预览。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { Monitor, Smartphone } from "lucide-react";
import type { SiteLocale } from "@walker/shared/i18n";
import {
  enhanceArticleMediaHtml,
  LOCAL_MEDIA_URL_PREFIX,
  parseExternalVideoUrl,
} from "@walker/shared/media";
import { resolveMediaPreviewUrl } from "../../api/media";

interface Props {
  title: string;
  body: string;
  locale?: SiteLocale;
}

export function ArticleEditorialPreview({ title, body, locale = "zh-CN" }: Props) {
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const containerRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => {
    const rawHtml = marked.parse(body || "", { async: false, gfm: true, breaks: true }) as string;
    const sanitized = DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
      ADD_TAGS: ["span"],
      ADD_ATTR: ["class", "title"],
    });
    return enhanceArticleMediaHtml(sanitized, { locale });
  }, [body, locale]);

  // 鉴权解析草稿中未发布的本地 /uploads/media/* 图片，以及绑定外链视频点击试播
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let cancelled = false;

    const imgs = Array.from(root.querySelectorAll<HTMLImageElement>("img[src]"));
    for (const img of imgs) {
      const rawSrc = img.getAttribute("src") ?? "";
      if (rawSrc.startsWith(LOCAL_MEDIA_URL_PREFIX)) {
        void resolveMediaPreviewUrl(rawSrc).then((blobUrl) => {
          if (!cancelled && blobUrl) img.src = blobUrl;
        });
      }
    }

    const onClick = (e: MouseEvent) => {
      const trigger = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".media-embed-trigger");
      if (!trigger || !root.contains(trigger)) return;
      e.preventDefault();
      const figure = trigger.closest<HTMLElement>("[data-media-embed]");
      const shell = figure?.querySelector<HTMLElement>(".media-embed-shell");
      const watchUrl = figure?.dataset.watchUrl ?? "";
      const verified = watchUrl ? parseExternalVideoUrl(watchUrl) : null;
      if (!shell || !verified) return;
      const iframe = document.createElement("iframe");
      iframe.className = "media-embed-frame";
      iframe.src = verified.embedUrl;
      iframe.title = trigger.getAttribute("aria-label") || "Video preview";
      iframe.allow = "fullscreen; picture-in-picture; encrypted-media";
      iframe.allowFullscreen = true;
      iframe.referrerPolicy = "strict-origin-when-cross-origin";
      shell.replaceChildren(iframe);
    };

    const onPlay = (e: Event) => {
      if (e.target instanceof HTMLVideoElement) {
        e.target.closest(".media-video-frame")?.classList.add("is-playing");
      }
    };

    root.addEventListener("click", onClick);
    root.addEventListener("play", onPlay, true);
    return () => {
      cancelled = true;
      root.removeEventListener("click", onClick);
      root.removeEventListener("play", onPlay, true);
    };
  }, [html]);

  return (
    <div className="editorial-preview-wrap">
      <div className="editorial-preview-bar">
        <span className="muted">所见即所发（同构前台暖纸排版）</span>
        <div className="locale-switch" role="group" aria-label="预览视口宽度">
          <button
            type="button"
            className={`locale-switch-btn${viewport === "desktop" ? " is-active" : ""}`}
            aria-pressed={viewport === "desktop"}
            onClick={() => setViewport("desktop")}
          >
            <Monitor size={13} aria-hidden="true" />桌面
          </button>
          <button
            type="button"
            className={`locale-switch-btn${viewport === "mobile" ? " is-active" : ""}`}
            aria-pressed={viewport === "mobile"}
            onClick={() => setViewport("mobile")}
          >
            <Smartphone size={13} aria-hidden="true" />手机
          </button>
        </div>
      </div>

      <div className={`editorial-preview-stage is-${viewport}`}>
        <article className="editorial-preview-paper">
          <h1 className="editorial-preview-title">{title || "无标题草稿"}</h1>
          <div
            ref={containerRef}
            className="editorial-preview-prose"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </article>
      </div>
    </div>
  );
}
