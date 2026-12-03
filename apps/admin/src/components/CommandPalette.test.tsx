import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockQuery, renderAdmin } from "../test/fixtures";
import { CommandPalette } from "./CommandPalette";

const { useContentMock, navigateMock } = vi.hoisted(() => ({
  useContentMock: vi.fn(),
  navigateMock: vi.fn(),
}));

vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock("../api/queries", () => ({
  useContent: useContentMock,
}));

describe("CommandPalette（500ms WebKit IME Enter 防误触）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useContentMock.mockReturnValue(mockQuery({ data: [{ id: "alpha", slug: "alpha", title: "Alpha" }] }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("组合输入中与 compositionEnd 后 500ms 内按 Enter 不触发跳转；超过 500ms 后正常跳转", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const onClose = vi.fn();

    renderAdmin(<CommandPalette open onClose={onClose} />);
    const input = screen.getByPlaceholderText("搜索文章标题、slug 或系统入口…");

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigateMock).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input);
    vi.advanceTimersByTime(250);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigateMock).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(navigateMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledTimes(1);
  });
});
