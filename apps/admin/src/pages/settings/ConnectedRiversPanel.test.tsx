import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { loadConnectedRivers } from "../../shared/rivers-config";
import { ConnectedRiversPanel } from "./ConnectedRiversPanel";

beforeEach(() => {
  window.localStorage.clear();
});

describe("ConnectedRiversPanel（通用大河插件位配置）", () => {
  it("默认启用独立 Studio 模式，支持切回旧版兜底，并动态接入第二条独立大河", () => {
    render(<ConnectedRiversPanel />);

    expect(loadConnectedRivers()[0]?.mode).toBe("studio");
    fireEvent.click(screen.getByRole("button", { name: "本地仓库直连（兼容模式）" }));
    expect(loadConnectedRivers()[0]?.mode).toBe("legacy");
    fireEvent.click(screen.getByRole("button", { name: "独立 Studio 控制面（iframe）" }));
    expect(loadConnectedRivers()[0]?.mode).toBe("studio");

    fireEvent.change(screen.getByPlaceholderText(/大河名称/), { target: { value: "Second River" } });
    fireEvent.change(screen.getByPlaceholderText(/大河主站地址/), { target: { value: "https://river2.example.com" } });
    fireEvent.change(screen.getByPlaceholderText(/Studio 嵌入地址/), { target: { value: "https://studio2.example.com/embed" } });
    fireEvent.click(screen.getByRole("button", { name: "接入大河" }));

    const saved = loadConnectedRivers();
    expect(saved.length).toBe(2);
    expect(saved[1]?.id).toBe("second-river");
    expect(saved[1]?.studioOrigin).toBe("https://studio2.example.com");
  });
});
