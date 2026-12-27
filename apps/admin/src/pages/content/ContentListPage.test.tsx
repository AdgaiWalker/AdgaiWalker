import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentLedgerEntry } from "@walker/shared/ops";
import { makeExportSeriesMock, makeLedgerEntry, mockMutation, mockQuery } from "../../test/fixtures";
import { ContentListPage } from "./ContentListPage";

const {
  useContentMock,
  useGraphHealthMock,
  useContentSyncStatusMock,
  useContentSyncPullMock,
  useContentDraftBackupMock,
  useSaveContentMock,
  prefetchContentDetailMock,
  exportAdminContentMock,
  downloadTextFileMock,
  navigateMock,
} = vi.hoisted(() => ({
  useContentMock: vi.fn(),
  useGraphHealthMock: vi.fn(),
  useContentSyncStatusMock: vi.fn(),
  useContentSyncPullMock: vi.fn(),
  useContentDraftBackupMock: vi.fn(),
  useSaveContentMock: vi.fn(),
  prefetchContentDetailMock: vi.fn(),
  exportAdminContentMock: vi.fn(),
  downloadTextFileMock: vi.fn(),
  navigateMock: vi.fn(),
}));

vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock("../../api/queries", () => ({
  useContent: useContentMock,
  useGraphHealth: useGraphHealthMock,
  useContentSyncStatus: useContentSyncStatusMock,
  useContentSyncPull: useContentSyncPullMock,
  useContentDraftBackup: useContentDraftBackupMock,
  useSaveContent: useSaveContentMock,
  prefetchContentDetail: prefetchContentDetailMock,
  exportAdminContent: exportAdminContentMock,
  downloadTextFile: downloadTextFileMock,
  exportSeriesFile: makeExportSeriesMock(exportAdminContentMock, downloadTextFileMock),
}));

const ITEMS: Array<ContentLedgerEntry & { id: string }> = [
  makeLedgerEntry({ slug: "post-draft", title: "草稿文章一", dirty: true, series: "设计思考", seriesOrder: 2, publication: { currentPublicHash: "hash-new", publishedHash: null, verifiedAt: null, indexedHash: null, latestAttemptStage: null } }),
  makeLedgerEntry({ slug: "post-live", title: "已确证文章", type: "project", group: "product", series: "设计思考", seriesOrder: 1, publication: { currentPublicHash: "hash-v1", publishedHash: "hash-v1", verifiedAt: "2026-11-23T09:00:00.000Z", indexedHash: "hash-v1", latestAttemptStage: "PUBLISHED" }, updatedAt: "2026-11-23T09:00:00.000Z" }),
  makeLedgerEntry({ slug: "post-indexed", title: "Git 老文章已公开", publication: { currentPublicHash: "hash-idx", publishedHash: null, verifiedAt: null, indexedHash: "hash-idx", latestAttemptStage: null }, updatedAt: "2026-11-23T08:00:00.000Z" }),
  makeLedgerEntry({ slug: "post-pending", title: "Git 新公开待索引文章", publication: { currentPublicHash: "hash-pending", publishedHash: null, verifiedAt: null, indexedHash: null, latestAttemptStage: null }, updatedAt: "2026-11-23T07:00:00.000Z" }),
];

beforeEach(() => {
  vi.clearAllMocks();
  useContentMock.mockReturnValue(mockQuery({ data: ITEMS, total: ITEMS.length, generatedAt: "2026-11-23T10:00:00.000Z", gitAvailable: true, publicationAvailable: true }));
  useGraphHealthMock.mockReturnValue(mockQuery({ issues: [{ kind: "orphan", nodeId: "note:post-pending", slug: "post-pending", title: "Git 新公开待索引文章", detail: "正文内链 0" }] }));
  useContentSyncStatusMock.mockReturnValue({ data: { available: true, behind: 0, ahead: 0, dirtyFiles: [], incomingFiles: [], conflicts: [], fetchError: null }, refetch: vi.fn() });
  useContentSyncPullMock.mockReturnValue(mockMutation(async () => ({ ok: true, message: "已同步" })));
  useContentDraftBackupMock.mockReturnValue(mockMutation(async () => ({ ok: true, message: "已备份到 drafts" })));
  useSaveContentMock.mockReturnValue(mockMutation(async ({ slug }: { slug: string }) => ({ slug, raw: "", hash: "h1" })));
  prefetchContentDetailMock.mockResolvedValue(undefined);
  exportAdminContentMock.mockResolvedValue({
    format: "walker-series-markdown/v1",
    series: "设计思考",
    count: 2,
    exportedAt: "2026-11-24T00:00:00.000Z",
    sha256: "abc",
    filename: "设计思考.md",
    markdown: "# 设计思考\n",
    slugs: ["post-live", "post-draft"],
  });
});

describe("ContentListPage（极简零弹窗首页 + 系列筛选）", () => {
  it("严格区分已上线 / 已公开 / 待核验 / 草稿，不把干净公开文章误标草稿", () => {
    render(
      <MemoryRouter initialEntries={["/content"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(screen.getByText("草稿文章一")).toBeTruthy();
    expect(screen.getByText("已确证文章")).toBeTruthy();
    expect(screen.getByText("Git 老文章已公开")).toBeTruthy();
    expect(screen.getByText("Git 新公开待索引文章")).toBeTruthy();
    expect(screen.getAllByText("草稿").length).toBe(2);
    expect(screen.getAllByText("已公开").length).toBe(2);
    expect(screen.getAllByText("已上线").length).toBe(1);
    expect(screen.getAllByText("待核验").length).toBe(1);
  });

  it("支持按标题、slug 与系列名搜索，以及 3 态筛选与孤岛筛选（默认跳过 /ops/graph，切到孤岛才启用）", () => {
    render(
      <MemoryRouter initialEntries={["/content"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(useGraphHealthMock).toHaveBeenCalledWith(false);
    expect(useGraphHealthMock).not.toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "已公开" }));
    expect(screen.queryByText("草稿文章一")).toBeNull();
    expect(screen.getByText("已确证文章")).toBeTruthy();
    expect(useGraphHealthMock).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.change(screen.getByLabelText("搜索文章"), { target: { value: "设计思考" } });
    expect(screen.getByText("草稿文章一")).toBeTruthy();
    expect(screen.getByText("已确证文章")).toBeTruthy();
    expect(screen.queryByText("Git 老文章已公开")).toBeNull();

    fireEvent.change(screen.getByLabelText("搜索文章"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "孤岛" }));
    expect(useGraphHealthMock).toHaveBeenLastCalledWith(true);
    expect(screen.getByText("Git 新公开待索引文章")).toBeTruthy();
    expect(screen.queryByText("已确证文章")).toBeNull();
  });

  it("悬停或聚焦文章行时预取详情数据，并在 saveData=true 时跳过资源预热", () => {
    const originalConnection = (navigator as Navigator & { connection?: unknown }).connection;
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    try {
      const { container } = render(
        <MemoryRouter initialEntries={["/content"]}>
          <ContentListPage />
        </MemoryRouter>,
      );
      const rows = container.querySelectorAll(".article-row");
      expect(rows.length).toBeGreaterThan(1);
      fireEvent.mouseEnter(rows[0]!);
      expect(prefetchContentDetailMock).toHaveBeenCalledWith("post-draft");
      const secondLink = rows[1]!.querySelector("a")!;
      fireEvent.focus(secondLink);
      expect(prefetchContentDetailMock).toHaveBeenCalledWith("post-live");
    } finally {
      Object.defineProperty(navigator, "connection", { configurable: true, value: originalConnection });
    }
  });

  it("仅 dirtyCount > 0 不弹黄色警告条，只显示安静工具栏备份按钮；behind > 0 时才显示同步条", async () => {
    const backupMutate = vi.fn(async () => ({ ok: true, message: "已将 1 篇草稿备份到 drafts" }));
    useContentDraftBackupMock.mockReturnValue({ isPending: false, mutateAsync: backupMutate });
    useContentSyncStatusMock.mockReturnValue({
      data: { available: true, behind: 0, ahead: 0, dirtyFiles: ["content/log/post-draft.md"], incomingFiles: [], conflicts: [], fetchError: null },
      refetch: vi.fn(),
    });

    const { container, unmount } = render(
      <MemoryRouter>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(container.querySelector(".release-strip.warn")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /备份草稿 \(1\)/ }));
    await waitFor(() => expect(backupMutate).toHaveBeenCalledTimes(1));
    unmount();

    useContentSyncStatusMock.mockReturnValue({
      data: { available: true, behind: 2, ahead: 0, dirtyFiles: ["content/log/post-draft.md"], incomingFiles: [], conflicts: [], fetchError: null },
      refetch: vi.fn(),
    });
    render(
      <MemoryRouter>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(screen.getByText("GitHub 有 2 个新提交待拉取")).toBeTruthy();
    expect(screen.getByRole("button", { name: "拉取最新" })).toBeTruthy();
  });

  it("零弹窗一键新建：点击「新建」直接生成 draft-YYYY-MM-DD 草稿并跳转编辑器（含碰撞顺延）", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const baseSlug = `draft-${today}`;
    useContentMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: [{ ...ITEMS[0]!, id: baseSlug, slug: baseSlug, title: "已存在" }],
        total: 1,
        generatedAt: "2026-11-24T00:00:00.000Z",
        gitAvailable: true,
        publicationAvailable: true,
      },
      refetch: vi.fn(),
    });
    const saveMutate = vi.fn(async ({ slug }: { slug: string }) => ({ slug, raw: "", hash: "h2" }));
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: saveMutate });

    render(
      <MemoryRouter>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    await waitFor(() =>
      expect(saveMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: `${baseSlug}-2`,
          expectedHash: null,
          raw: expect.stringMatching(/title: ""[\s\S]*type: knowledge[\s\S]*hall: lab[\s\S]*visibility: draft/),
        }),
      ),
    );
    expect(navigateMock).toHaveBeenCalledWith(`/content/${baseSlug}-2`);
  });

  it("?new= 与 ?newTitle= 直接创建草稿并跳转编辑页（无弹窗）", async () => {
    const saveMutate = vi.fn(async ({ slug }: { slug: string }) => ({ slug, raw: "", hash: "h1" }));
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: saveMutate });

    const rNew = render(
      <MemoryRouter initialEntries={["/content?new=ghost-note"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(saveMutate).toHaveBeenCalledWith(expect.objectContaining({ slug: "ghost-note", expectedHash: null })));
    expect(navigateMock).toHaveBeenCalledWith("/content/ghost-note");
    rNew.unmount();

    saveMutate.mockClear();
    navigateMock.mockClear();
    render(
      <MemoryRouter initialEntries={["/content?newTitle=Wiki%20Guide"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(saveMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "wiki-guide",
          raw: expect.stringContaining('title: "Wiki Guide"'),
        }),
      ),
    );
    expect(navigateMock).toHaveBeenCalledWith("/content/wiki-guide");
  });

  it("点击行内系列胶囊筛选并按 seriesOrder 1..N 排序，支持导出 .md / 导出包与清除", async () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/content"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "设计思考 #2" }));
    expect(screen.getByText("设计思考 · 2 篇")).toBeTruthy();
    const titles = Array.from(container.querySelectorAll(".article-row-title")).map((el) => el.textContent);
    expect(titles).toEqual(["已确证文章", "草稿文章一"]);

    fireEvent.click(screen.getByRole("button", { name: "导出 .md" }));
    await waitFor(() => expect(exportAdminContentMock).toHaveBeenCalledWith({ series: "设计思考", format: "markdown" }));
    expect(downloadTextFileMock).toHaveBeenCalledWith("设计思考.md", "# 设计思考\n", "text/markdown;charset=utf-8");

    exportAdminContentMock.mockResolvedValueOnce({
      format: "walker-content-bundle/v1",
      exportedAt: "2026-11-24T00:00:00.000Z",
      count: 2,
      bundleHash: "bh",
      series: "设计思考",
      items: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "导出包" }));
    await waitFor(() => expect(exportAdminContentMock).toHaveBeenCalledWith({ series: "设计思考", format: "bundle" }));
    expect(downloadTextFileMock).toHaveBeenCalledWith("设计思考.json", expect.stringContaining("walker-content-bundle/v1"), "application/json");

    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(screen.queryByText("设计思考 · 2 篇")).toBeNull();
  });

  it("按最近修改时间（updatedAt）倒序排列，同时间按 slug 升序兜底", () => {
    useContentMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: [
          { ...ITEMS[3]!, id: "older-b", slug: "older-b", title: "更早 B", updatedAt: "2026-11-20T08:00:00.000Z" },
          { ...ITEMS[0]!, id: "same-z", slug: "same-z", title: "同时刻 Z", updatedAt: "2026-11-24T12:00:00.000Z" },
          { ...ITEMS[1]!, id: "newest", slug: "newest", title: "最近更新", updatedAt: "2026-11-28T09:00:00.000Z" },
          { ...ITEMS[2]!, id: "same-a", slug: "same-a", title: "同时刻 A", updatedAt: "2026-11-24T12:00:00.000Z" },
        ],
        total: 4,
        generatedAt: "2026-11-28T09:00:00.000Z",
        gitAvailable: true,
        publicationAvailable: true,
      },
      refetch: vi.fn(),
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/content"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    const orderedTitles = Array.from(container.querySelectorAll(".article-row-title")).map((el) => el.textContent);
    expect(orderedTitles).toEqual(["最近更新", "同时刻 A", "同时刻 Z", "更早 B"]);
  });
});
