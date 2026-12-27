import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  GoodloopContainerSummary,
  GoodloopPublishPreviewResponse,
  GoodloopTreePageSummary,
} from "@walker/shared/goodloop";
import { GoodloopSyncDialog } from "./GoodloopSyncDialog";

const CONTAINERS: GoodloopContainerSummary[] = [
  {
    id: "beginner",
    title: "入门",
    pathTitles: ["Prompt 手册", "入门"],
    kind: "group",
    pages: [{ doc: "first-task" }, { doc: "install" }],
  },
  {
    id: "tools",
    title: "工具",
    pathTitles: ["工具"],
    kind: "section",
    pages: [{ doc: "tools" }],
  },
];

const PAGES: GoodloopTreePageSummary[] = [
  {
    doc: "first-task",
    title: "对照三份资料，做一个决定",
    groupId: "beginner",
    groupTitle: "入门",
    groupPath: ["Prompt 手册", "入门"],
    index: 0,
    sourceKind: "native",
    sourceSlug: null,
    url: "https://goodloop.si/start/first-task",
    hasMdxComponents: true,
  },
  {
    doc: "install",
    title: "装好环境",
    groupId: "beginner",
    groupTitle: "入门",
    groupPath: ["Prompt 手册", "入门"],
    index: 1,
    sourceKind: "native",
    sourceSlug: null,
    url: "https://goodloop.si/start/install",
    hasMdxComponents: false,
  },
];

const PAGE_TITLES: Record<string, string> = {
  "first-task": "对照三份资料，做一个决定",
  install: "装好环境",
  tools: "工具",
};

const INSERT_PREVIEW: GoodloopPublishPreviewResponse = {
  slug: "my-draft",
  title: "我的草稿",
  doc: "my-draft",
  url: "https://goodloop.si/start/my-draft",
  mode: "insert",
  targetGroupId: "beginner",
  targetGroupTitle: "入门",
  markdown: "---\ntitle: 我的草稿\n---\n\n正文\n",
  existingMarkdown: null,
  diff: { addedCount: 5, removedCount: 0, unchangedCount: 0, hasChanges: true, lines: [] },
  referencedAnchors: [],
  unresolvedWikiLinks: [{ raw: "[[private-note]]", targetSlug: "private-note", label: "private-note" }],
  resolvedWikiLinks: [],
  replacedHasComponents: false,
  existingLocation: null,
  warnings: [],
};

const REPLACE_PREVIEW: GoodloopPublishPreviewResponse = {
  slug: "my-draft",
  title: "新版决定指南",
  doc: "first-task",
  url: "https://goodloop.si/start/first-task",
  mode: "replace",
  targetGroupId: "beginner",
  targetGroupTitle: "入门",
  markdown: "---\ntitle: 新版决定指南\n---\n\n新正文\n",
  existingMarkdown: "---\ntitle: 旧版决定指南\n---\n\n旧正文\n",
  diff: {
    addedCount: 1,
    removedCount: 1,
    unchangedCount: 0,
    hasChanges: true,
    lines: [
      { type: "removed", text: "旧正文", oldLineNumber: 1 },
      { type: "added", text: "新正文", newLineNumber: 1 },
    ],
  },
  referencedAnchors: [{ anchor: "#assign", referencedBy: ["handbook", "apprentice"], presentInNew: false }],
  unresolvedWikiLinks: [],
  resolvedWikiLinks: [],
  replacedHasComponents: true,
  existingLocation: null,
  warnings: [],
};

describe("GoodloopSyncDialog（插入/替换 + @walker/shared 预览提醒 + 二次确认）", () => {
  it("静息态（open=false）零渲染", () => {
    const { container } = render(
      <GoodloopSyncDialog
        open={false}
        slug="my-draft"
        containers={CONTAINERS}
        pages={PAGES}
        pageTitles={PAGE_TITLES}
        onClose={vi.fn()}
        onRequestPreview={vi.fn()}
        onConfirmPublish={vi.fn()}
      />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("支持选格子与位置（第 1 篇）并展示无法链接的双链提醒；取消零写请求，确认传 confirm: true", async () => {
    const onRequestPreview = vi.fn(async () => INSERT_PREVIEW);
    const onClose = vi.fn();
    const onConfirmPublish = vi.fn();

    render(
      <GoodloopSyncDialog
        open
        slug="my-draft"
        containers={CONTAINERS}
        pages={PAGES}
        pageTitles={PAGE_TITLES}
        onClose={onClose}
        onRequestPreview={onRequestPreview}
        onConfirmPublish={onConfirmPublish}
      />,
    );

    expect(await screen.findByText("https://goodloop.si/start/my-draft")).toBeTruthy();
    expect(screen.getByText("[[private-note]]")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("选择位置"), { target: { value: "first" } });
    await waitFor(() =>
      expect(onRequestPreview).toHaveBeenLastCalledWith(
        { mode: "insert", groupId: "beginner", position: "first" },
        expect.any(AbortSignal),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirmPublish).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认发到 Goodloop" }));
    expect(onConfirmPublish).toHaveBeenCalledWith({
      slug: "my-draft",
      target: { mode: "insert", groupId: "beginner", position: "first" },
      confirm: true,
    });
  });

  it("切换到「替换已有一页」时展示服务端新旧对比、单井号被引用锚点与 .mdx 组件提醒，且树刷新不重置用户选择", async () => {
    const onRequestPreview = vi.fn(async (target) =>
      target.mode === "replace" ? REPLACE_PREVIEW : INSERT_PREVIEW,
    );
    const onConfirmPublish = vi.fn();

    const { rerender } = render(
      <GoodloopSyncDialog
        open
        slug="my-draft"
        containers={CONTAINERS}
        pages={PAGES}
        pageTitles={PAGE_TITLES}
        onClose={vi.fn()}
        onRequestPreview={onRequestPreview}
        onConfirmPublish={onConfirmPublish}
      />,
    );

    await screen.findByText("https://goodloop.si/start/my-draft");
    fireEvent.click(screen.getByRole("button", { name: "替换已有一页" }));

    expect(await screen.findByText("https://goodloop.si/start/first-task")).toBeTruthy();
    expect(screen.getByText("#assign")).toBeTruthy();
    expect(screen.queryByText("##assign")).toBeNull();
    expect(screen.getByText(/被 handbook、apprentice 引用（新文缺失，请核对）/)).toBeTruthy();
    expect(screen.getByText("组件提醒")).toBeTruthy();
    expect(screen.getByText("旧正文")).toBeTruthy();
    expect(screen.getByText("新正文")).toBeTruthy();

    // 模拟弹窗打开期间后台轮询刷新传入新数组引用：用户已选「替换已有一页」与目标页不得被重置
    fireEvent.change(screen.getByLabelText("选择要替换的页面"), { target: { value: "install" } });
    rerender(
      <GoodloopSyncDialog
        open
        slug="my-draft"
        containers={[...CONTAINERS]}
        pages={[...PAGES]}
        pageTitles={{ ...PAGE_TITLES }}
        onClose={vi.fn()}
        onRequestPreview={onRequestPreview}
        onConfirmPublish={onConfirmPublish}
      />,
    );
    await waitFor(() =>
      expect((screen.getByLabelText("选择要替换的页面") as HTMLSelectElement).value).toBe("install"),
    );

    fireEvent.click(screen.getByRole("button", { name: "确认替换并发布" }));
    expect(onConfirmPublish).toHaveBeenCalledWith({
      slug: "my-draft",
      target: { mode: "replace", doc: "install" },
      confirm: true,
    });
  });
});
