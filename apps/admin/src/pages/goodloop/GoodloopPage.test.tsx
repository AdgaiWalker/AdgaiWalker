import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listGoodloopContainers, type GoodloopTree, type GoodloopTreeResponse } from "@walker/shared/goodloop";
import { mockMutation, mockQuery } from "../../test/fixtures";
import { GoodloopPage } from "./GoodloopPage";

const { useGoodloopTreeMock, useMoveGoodloopPageMock, useRemoveGoodloopPageMock } = vi.hoisted(() => ({
  useGoodloopTreeMock: vi.fn(),
  useMoveGoodloopPageMock: vi.fn(),
  useRemoveGoodloopPageMock: vi.fn(),
}));

vi.mock("../../api/goodloop", async (orig) => {
  const actual = await orig<typeof import("../../api/goodloop")>();
  return {
    ...actual,
    useGoodloopTree: useGoodloopTreeMock,
    useMoveGoodloopPage: useMoveGoodloopPageMock,
    useRemoveGoodloopPage: useRemoveGoodloopPageMock,
  };
});

const SAMPLE_TREE: GoodloopTree = {
  id: "goodloop",
  parentId: null,
  children: [
    { id: "home", title: "DIYBOT 工作手册", kind: "home", route: "/" },
    {
      id: "prompt-handbook",
      title: "Prompt 手册",
      kind: "section",
      children: [
        {
          id: "beginner",
          title: "入门",
          kind: "group",
          pages: [
            { doc: "first-task" },
            { doc: "my-bot", source: "iwalk:my-bot" },
          ],
        },
      ],
    },
    { id: "tools", title: "工具", kind: "section", pages: [{ doc: "tools" }] },
    { id: "github", title: "GitHub", kind: "external", href: "https://github.com/AdgaiWalker/deepseek-bot-guide" },
  ],
};

const TREE_RES: GoodloopTreeResponse = {
  enabled: true,
  goodloopOrigin: "https://goodloop.si",
  tree: SAMPLE_TREE,
  containers: listGoodloopContainers(SAMPLE_TREE),
  pageTitles: {
    "first-task": "对照三份资料，做一个决定",
    "my-bot": "我的 Bot",
    tools: "工具",
  },
  pages: [],
  locationsBySlug: {},
  recordsByDoc: {},
  recordsBySlug: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  useGoodloopTreeMock.mockReturnValue(mockQuery(TREE_RES));
  useMoveGoodloopPageMock.mockReturnValue(mockMutation(async () => ({ record: { doc: "my-bot", state: "VERIFYING", url: "https://goodloop.si/start/my-bot", updatedAt: "2026-12-08T19:00:00Z" }, tree: SAMPLE_TREE })));
  useRemoveGoodloopPageMock.mockReturnValue(mockMutation(async () => ({ record: { doc: "my-bot", state: "REMOVED", url: "https://goodloop.si/start/my-bot", updatedAt: "2026-12-08T19:00:00Z" }, tree: SAMPLE_TREE })));
});

describe("GoodloopPage（目录树管理：只读主页 + 上移/下移/换格子/移出二次确认）", () => {
  it("完整渲染目录树，主页与外链只读，明确区分 iwalk 文章与原有页面", () => {
    render(
      <MemoryRouter>
        <GoodloopPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("DIYBOT 工作手册")).toBeTruthy();
    expect(screen.getByText("主页 · 只读")).toBeTruthy();
    expect(screen.getByText("外链 · 只读")).toBeTruthy();
    expect(screen.getByText("iwalk 文章")).toBeTruthy();
    expect(screen.getAllByText("原有页面").length).toBe(2);
    expect(screen.getByRole("link", { name: "编辑原文" }).getAttribute("href")).toBe("/content/my-bot");

    // 单篇分组（工具）禁止移出或换格子，防止提交后被后端 cannot-empty-group 拦截
    const removeTools = screen.getByRole("button", { name: "移出 工具" }) as HTMLButtonElement;
    const moveTools = screen.getByRole("button", { name: "移动 工具" }) as HTMLButtonElement;
    expect(removeTools.disabled).toBe(true);
    expect(moveTools.disabled).toBe(true);
    expect(removeTools.title).toContain("至少保留 1 篇");
  });

  it("上移、换格子与移出均需二次确认弹窗；取消零请求，确认传 confirm: true", async () => {
    const moveMutate = vi.fn(async () => ({ record: { doc: "my-bot", state: "VERIFYING", url: "https://goodloop.si/start/my-bot", updatedAt: "2026-12-08T19:00:00Z" }, tree: SAMPLE_TREE }));
    const removeMutate = vi.fn(async () => ({ record: { doc: "first-task", state: "REMOVED", url: "https://goodloop.si/start/first-task", updatedAt: "2026-12-08T19:00:00Z" }, tree: SAMPLE_TREE }));
    useMoveGoodloopPageMock.mockReturnValue({ isPending: false, mutateAsync: moveMutate });
    useRemoveGoodloopPageMock.mockReturnValue({ isPending: false, mutateAsync: removeMutate });

    render(
      <MemoryRouter>
        <GoodloopPage />
      </MemoryRouter>,
    );

    // 1. 上移：取消零请求，确认传 first + confirm: true
    fireEvent.click(screen.getByRole("button", { name: "上移 我的 Bot" }));
    expect(screen.getByText("确认调整顺序？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(moveMutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "上移 我的 Bot" }));
    fireEvent.click(screen.getByRole("button", { name: "确认调整" }));
    await waitFor(() =>
      expect(moveMutate).toHaveBeenCalledWith({
        doc: "my-bot",
        targetGroupId: "beginner",
        position: "first",
        confirm: true,
      }),
    );

    // 2. 换格子：移至工具末尾
    fireEvent.click(screen.getByRole("button", { name: "移动 我的 Bot" }));
    expect(screen.getByText("移动到别的格子")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("目标格子"), { target: { value: "tools" } });
    fireEvent.click(screen.getByRole("button", { name: "确认移动" }));
    await waitFor(() =>
      expect(moveMutate).toHaveBeenLastCalledWith({
        doc: "my-bot",
        targetGroupId: "tools",
        position: "last",
        confirm: true,
      }),
    );

    // 3. 移出原有页面：提示保留仓库文件，确认传 confirm: true
    fireEvent.click(screen.getByRole("button", { name: "移出 对照三份资料，做一个决定" }));
    expect(screen.getByText(/仓库原文件保留/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认移出" }));
    await waitFor(() =>
      expect(removeMutate).toHaveBeenCalledWith({
        doc: "first-task",
        confirm: true,
      }),
    );
  });

  it("未配置 WALKER_GOODLOOP_REPO_DIR 时诚实展示未启用空态", () => {
    useGoodloopTreeMock.mockReturnValue(
      mockQuery({
        enabled: false,
        goodloopOrigin: "https://goodloop.si",
        tree: null,
        containers: [],
        pageTitles: {},
        pages: [],
        locationsBySlug: {},
        recordsByDoc: {},
        recordsBySlug: {},
      }),
    );
    render(
      <MemoryRouter>
        <GoodloopPage />
      </MemoryRouter>,
    );
    expect(screen.getByText("Goodloop 发布未启用")).toBeTruthy();
  });
});
