import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentLedgerEntry } from "@walker/shared";
import { ContentListPage } from "./ContentListPage";

const {
  useContentMock,
  useGraphHealthMock,
  useContentSyncStatusMock,
  useContentSyncPullMock,
  useContentDraftBackupMock,
  useSaveContentMock,
  navigateMock,
} = vi.hoisted(() => ({
  useContentMock: vi.fn(),
  useGraphHealthMock: vi.fn(),
  useContentSyncStatusMock: vi.fn(),
  useContentSyncPullMock: vi.fn(),
  useContentDraftBackupMock: vi.fn(),
  useSaveContentMock: vi.fn(),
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
}));

const ITEMS: Array<ContentLedgerEntry & { id: string }> = [
  {
    id: "post-draft",
    slug: "post-draft",
    title: "草稿文章一",
    type: "knowledge",
    group: "article",
    stage: "live", // 旧 stage=live 但未线上确证，不得显示为已上线
    visibility: "public",
    missing: [],
    dirty: true,
    publication: {
      currentPublicHash: "hash-new",
      publishedHash: null,
      verifiedAt: null,
      indexedHash: null,
      latestAttemptStage: null,
    },
    updatedAt: "2026-11-23T10:00:00.000Z",
  },
  {
    id: "post-live",
    slug: "post-live",
    title: "已确证文章",
    type: "project",
    group: "product",
    stage: "live",
    visibility: "public",
    missing: [],
    dirty: false,
    publication: {
      currentPublicHash: "hash-v1",
      publishedHash: "hash-v1",
      verifiedAt: "2026-11-23T09:00:00.000Z",
      indexedHash: "hash-v1",
      latestAttemptStage: "PUBLISHED",
    },
    updatedAt: "2026-11-23T09:00:00.000Z",
  },
  {
    id: "post-indexed",
    slug: "post-indexed",
    title: "Git 老文章已公开",
    type: "knowledge",
    group: "article",
    stage: "live",
    visibility: "public",
    missing: [],
    dirty: false,
    publication: {
      currentPublicHash: "hash-idx",
      publishedHash: null,
      verifiedAt: null,
      indexedHash: "hash-idx",
      latestAttemptStage: null,
    },
    updatedAt: "2026-11-23T08:00:00.000Z",
  },
  {
    id: "post-pending",
    slug: "post-pending",
    title: "Git 新公开待索引文章",
    type: "knowledge",
    group: "article",
    stage: "live",
    visibility: "public",
    missing: [],
    dirty: false,
    publication: {
      currentPublicHash: "hash-pending",
      publishedHash: null,
      verifiedAt: null,
      indexedHash: null,
      latestAttemptStage: null,
    },
    updatedAt: "2026-11-23T07:00:00.000Z",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  useContentMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: { data: ITEMS, total: ITEMS.length, generatedAt: "2026-11-23T10:00:00.000Z", gitAvailable: true, publicationAvailable: true },
    refetch: vi.fn(),
  });
  useGraphHealthMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: {
      issues: [{ kind: "orphan", nodeId: "note:post-pending", slug: "post-pending", title: "Git 新公开待索引文章", detail: "正文内链 0" }],
    },
    refetch: vi.fn(),
  });
  useContentSyncStatusMock.mockReturnValue({
    data: { available: true, behind: 0, ahead: 0, dirtyFiles: [], incomingFiles: [], conflicts: [], fetchError: null },
    refetch: vi.fn(),
  });
  useContentSyncPullMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ ok: true, message: "已同步" })) });
  useContentDraftBackupMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ ok: true, message: "已备份到 drafts" })) });
  useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ slug: "new-post", raw: "", hash: "h1" })) });
});

describe("ContentListPage（极简默认首页）", () => {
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
    expect(screen.getAllByText("草稿").length).toBe(2); // 1 筛选芯片 + 1 行徽章
    expect(screen.getAllByText("已公开").length).toBe(2); // 1 筛选芯片 + 1 行徽章
    expect(screen.getAllByText("已上线").length).toBe(1);
    expect(screen.getAllByText("待核验").length).toBe(1);
  });

  it("支持搜索与 3 态筛选（全部 / 草稿 / 已公开）", () => {
    render(
      <MemoryRouter initialEntries={["/content"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "已公开" }));
    expect(screen.queryByText("草稿文章一")).toBeNull();
    expect(screen.getByText("已确证文章")).toBeTruthy();
    expect(screen.getByText("Git 老文章已公开")).toBeTruthy();
    expect(screen.getByText("Git 新公开待索引文章")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.change(screen.getByLabelText("搜索文章"), { target: { value: "post-draft" } });
    expect(screen.getByText("草稿文章一")).toBeTruthy();
    expect(screen.queryByText("已确证文章")).toBeNull();
  });

  it("无草稿且无落后时不显示多余同步条；有草稿或落后时按需显现操作", async () => {
    const { rerender } = render(
      <MemoryRouter>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/备份草稿/)).toBeNull();
    expect(screen.queryByText(/拉取最新/)).toBeNull();

    const backupMutate = vi.fn(async () => ({ ok: true, message: "已将 1 篇草稿备份到 drafts" }));
    useContentDraftBackupMock.mockReturnValue({ isPending: false, mutateAsync: backupMutate });
    useContentSyncStatusMock.mockReturnValue({
      data: { available: true, behind: 2, ahead: 0, dirtyFiles: ["content/log/post-draft.md"], incomingFiles: [], conflicts: [], fetchError: null },
      refetch: vi.fn(),
    });
    rerender(
      <MemoryRouter>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(screen.getByText("GitHub 有 2 个新提交待拉取")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /备份草稿 \(1\)/ }));
    await waitFor(() => expect(backupMutate).toHaveBeenCalledTimes(1));
  });

  it("点击唯一主按钮「新建草稿」后自动生成 slug 并创建跳转至编辑画布", async () => {
    const saveMutate = vi.fn(async () => ({ slug: "hello-world", raw: "", hash: "h1" }));
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: saveMutate });
    render(
      <MemoryRouter>
        <ContentListPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "新建草稿" }));
    fireEvent.change(screen.getByPlaceholderText("输入文章标题"), { target: { value: "Hello World" } });
    fireEvent.change(screen.getByLabelText("公开栏目"), { target: { value: "use" } });
    fireEvent.click(screen.getByRole("button", { name: "开始写作" }));

    await waitFor(() =>
      expect(saveMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "hello-world",
          expectedHash: null,
          raw: expect.stringMatching(/type: knowledge[\s\S]*hall: condition[\s\S]*summary: "Hello World · hello-world"[\s\S]*level: AI-2/),
        }),
      ),
    );
    expect(navigateMock).toHaveBeenCalledWith("/content/hello-world");
  });

  it("新建草稿正确转义标题反斜杠，且同日纯中文标题自动顺延后缀避免 409 撞车", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const todaySlug = `post-${today}`;
    useContentMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: [
          {
            ...ITEMS[0]!,
            id: todaySlug,
            slug: todaySlug,
            title: "今日第一篇日记",
          },
        ],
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
    fireEvent.click(screen.getByRole("button", { name: "新建草稿" }));
    fireEvent.change(screen.getByPlaceholderText("输入文章标题"), { target: { value: "写给 \\极简\\ 的日记" } });
    fireEvent.click(screen.getByRole("button", { name: "开始写作" }));

    await waitFor(() =>
      expect(saveMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: `${todaySlug}-2`,
          raw: expect.stringContaining('title: "写给 \\\\极简\\\\ 的日记"'),
        }),
      ),
    );
  });

  it("草稿筛选为空时显示「暂无草稿」并提供「新建草稿」空态引导按钮", () => {
    useContentMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: ITEMS.slice(1),
        total: ITEMS.length - 1,
        generatedAt: "2026-11-24T00:00:00.000Z",
        gitAvailable: true,
        publicationAvailable: true,
      },
      refetch: vi.fn(),
    });

    render(
      <MemoryRouter initialEntries={["/content?filter=draft"]}>
        <ContentListPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("暂无草稿")).toBeTruthy();
    expect(screen.queryByText("没有匹配的文章")).toBeNull();

    const createButtons = screen.getAllByRole("button", { name: "新建草稿" });
    expect(createButtons).toHaveLength(2);
    fireEvent.click(createButtons[1]!);

    expect(screen.getByRole("heading", { name: "新建草稿" })).toBeTruthy();
    expect(screen.getByPlaceholderText("输入文章标题")).toBeTruthy();
  });

  it("支持「孤岛」筛选与 ?new= / ?newTitle= 自动打开新建弹窗", () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={["/content"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "孤岛" }));
    expect(screen.getByText("Git 新公开待索引文章")).toBeTruthy();
    expect(screen.queryByText("已确证文章")).toBeNull();
    unmount();

    const rNew = render(
      <MemoryRouter initialEntries={["/content?new=ghost-note"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "新建草稿" })).toBeTruthy();
    expect((screen.getByPlaceholderText("my-article-slug") as HTMLInputElement).value).toBe("ghost-note");
    rNew.unmount();

    render(
      <MemoryRouter initialEntries={["/content?newTitle=Wiki%20Guide"]}>
        <ContentListPage />
      </MemoryRouter>,
    );
    expect((screen.getByPlaceholderText("输入文章标题") as HTMLInputElement).value).toBe("Wiki Guide");
    expect((screen.getByPlaceholderText("my-article-slug") as HTMLInputElement).value).toBe("wiki-guide");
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
