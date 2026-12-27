import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  RIVER_EMBED_PROTOCOL_VERSION,
  type ConnectedRiverConfig,
} from "@walker/shared/goodloop";
import { RiverStudioEmbed } from "./RiverStudioEmbed";

const RIVER: ConnectedRiverConfig = {
  id: "goodloop",
  name: "Goodloop",
  origin: "https://goodloop.si",
  studioOrigin: "https://studio.goodloop.si",
  embedUrl: "https://studio.goodloop.si/embed",
  mode: "studio",
};

describe("RiverStudioEmbed (river-embed/v1 postMessage 严格同源校验)", () => {
  it("忽略非法 origin 的消息，仅接受配置 studioOrigin 的 river:ready 并回复 stream:init + stream:handoff", () => {
    const onSynced = vi.fn();
    const { container } = render(
      <RiverStudioEmbed
        river={RIVER}
        handoffDraft={{
          slug: "bot",
          title: "个人 BOT 技术栈",
          portableMarkdown: "## 1、底座\n",
          sourcePublic: true,
          lang: "zh-CN",
        }}
        onSynced={onSynced}
      />,
    );

    const iframe = container.querySelector("iframe") as HTMLIFrameElement;
    const postMessageMock = vi.fn();
    Object.defineProperty(iframe, "contentWindow", {
      value: { postMessage: postMessageMock },
      configurable: true,
    });

    // 1. Untrusted origin MUST be ignored
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "https://evil.example",
        data: {
          protocol: RIVER_EMBED_PROTOCOL_VERSION,
          type: "river:ready",
          riverId: "goodloop",
          capabilities: ["edit", "ingest", "pr"],
        },
      }),
    );
    expect(postMessageMock).not.toHaveBeenCalled();

    // 2. Trusted origin triggers stream:init + stream:handoff
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "https://studio.goodloop.si",
        data: {
          protocol: RIVER_EMBED_PROTOCOL_VERSION,
          type: "river:ready",
          riverId: "goodloop",
          capabilities: ["edit", "ingest", "pr"],
        },
      }),
    );
    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "stream:init", streamId: "iwalk" }),
      "https://studio.goodloop.si",
    );
    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "stream:handoff", slug: "bot" }),
      "https://studio.goodloop.si",
    );

    // 3. river:synced updates UI & notifies callback
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "https://studio.goodloop.si",
        data: {
          protocol: RIVER_EMBED_PROTOCOL_VERSION,
          type: "river:synced",
          riverId: "goodloop",
          slug: "bot",
          doc: "bot",
          url: "https://goodloop.si/start/bot",
          groupPath: ["工具"],
          mode: "commit",
        },
      }),
    );
    expect(onSynced).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/已同步至 Goodloop/)).toBeTruthy();
  });
});
