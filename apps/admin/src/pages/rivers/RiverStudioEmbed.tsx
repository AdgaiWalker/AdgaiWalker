import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Globe } from "lucide-react";
import {
  isValidRiverEmbedMessage,
  IWALK_STREAM_ID,
  RIVER_EMBED_PROTOCOL_VERSION,
  RIVER_MANIFEST_WELL_KNOWN_PATH,
  SITE_ORIGIN,
  type ConnectedRiverConfig,
  type RiverEmbedMessage,
} from "@walker/shared";

export interface RiverHandoffDraft {
  slug: string;
  title: string;
  portableMarkdown: string;
  sourcePublic: boolean;
  lang: string;
  sha256?: string;
}

export interface RiverStudioEmbedProps {
  river: ConnectedRiverConfig;
  handoffDraft?: RiverHandoffDraft | null;
  onSynced?: (payload: Extract<RiverEmbedMessage, { type: "river:synced" }>) => void;
}

function buildEmbedIframeSrc(embedUrl: string): string {
  try {
    const url = new URL(embedUrl);
    url.searchParams.set("embed", "1");
    if (typeof window !== "undefined" && window.location.origin) {
      url.searchParams.set("hostOrigin", window.location.origin);
    }
    return url.toString();
  } catch {
    return embedUrl;
  }
}

/**
 * 零耦合大河独立控制面嵌入壳（river-embed/v1）：
 * - 严格校验 event.origin === studioOrigin，拒绝任何未授权来源消息；
 * - 宿主机拿不到大河的 GitHub 令牌，安全边界彻底隔离。
 */
export function RiverStudioEmbed({ river, handoffDraft = null, onSynced }: RiverStudioEmbedProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;
  const handoffRef = useRef(handoffDraft);
  handoffRef.current = handoffDraft;

  const expectedOrigin = useMemo(() => {
    try {
      return new URL(river.embedUrl).origin;
    } catch {
      return river.studioOrigin.replace(/\/+$/, "");
    }
  }, [river.embedUrl, river.studioOrigin]);

  const iframeSrc = useMemo(() => buildEmbedIframeSrc(river.embedUrl), [river.embedUrl]);

  useEffect(() => {
    const sendInitAndHandoff = () => {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow) return;
      const initMsg: RiverEmbedMessage = {
        protocol: RIVER_EMBED_PROTOCOL_VERSION,
        type: "stream:init",
        streamId: IWALK_STREAM_ID,
        manifestUrl: `${SITE_ORIGIN}${RIVER_MANIFEST_WELL_KNOWN_PATH}`,
        locale: "zh-CN",
        theme: document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light",
      };
      targetWindow.postMessage(initMsg, expectedOrigin);
      if (handoffRef.current) {
        const handoffMsg: RiverEmbedMessage = {
          protocol: RIVER_EMBED_PROTOCOL_VERSION,
          type: "stream:handoff",
          ...handoffRef.current,
        };
        targetWindow.postMessage(handoffMsg, expectedOrigin);
      }
    };

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin) return;
      if (!isValidRiverEmbedMessage(event.data)) return;
      const msg = event.data;
      if (msg.type === "river:ready") {
        setReady(true);
        sendInitAndHandoff();
      } else if (msg.type === "river:synced") {
        setNotice({
          tone: "ok",
          text:
            msg.mode === "pr"
              ? `已在 ${river.name} 创建收录 PR：${msg.prUrl ?? msg.url}`
              : `已同步至 ${river.name} · ${msg.groupPath.join(" / ")}（${msg.url}）`,
        });
        onSyncedRef.current?.(msg);
      } else if (msg.type === "river:error") {
        setNotice({ tone: "err", text: msg.message || msg.code });
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [expectedOrigin, river.name]);

  useEffect(() => {
    if (!ready || !handoffDraft) return;
    const targetWindow = iframeRef.current?.contentWindow;
    if (!targetWindow) return;
    const handoffMsg: RiverEmbedMessage = {
      protocol: RIVER_EMBED_PROTOCOL_VERSION,
      type: "stream:handoff",
      ...handoffDraft,
    };
    targetWindow.postMessage(handoffMsg, expectedOrigin);
  }, [ready, handoffDraft, expectedOrigin]);

  return (
    <section className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <Globe size={16} aria-hidden="true" />
          <strong>{river.name} 独立控制面</strong>
          <span className={`badge ${ready ? "green" : ""}`}>
            {ready ? "river-embed/v1 已握手" : "连接中…"}
          </span>
        </div>
        <a
          className="btn btn-ghost"
          href={river.studioOrigin}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" />独立窗口打开
        </a>
      </div>

      {notice ? (
        <div className={`notice ${notice.tone === "err" ? "error-text" : ""}`} role="status">
          {notice.text}
        </div>
      ) : null}

      <iframe
        ref={iframeRef}
        title={`${river.name} Studio`}
        src={iframeSrc}
        style={{
          width: "100%",
          minHeight: "76vh",
          border: "1px solid var(--line)",
          borderRadius: 10,
          background: "var(--card, #fff)",
        }}
      />
    </section>
  );
}
