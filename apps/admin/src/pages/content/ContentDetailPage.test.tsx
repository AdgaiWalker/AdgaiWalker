import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import { clearAdminUiEvents, getAdminUiEvents } from "../../api/telemetry";
import { ContentDetailPage } from "./ContentDetailPage";

const {
  useContentMock,
  useContentDetailMock,
  useSaveContentMock,
  useDeleteContentMock,
  usePrepareContentReleaseMock,
  useTriggerContentReleaseMock,
  useVerifyContentReleaseMock,
  useReconcileContentReleaseMock,
  useCancelContentReleaseMock,
  useRecordSocialShareMock,
  useLatestContentReleaseMock,
  useContentVersionMock,
  useContentVersionHistoryMock,
  useGraphHealthMock,
  useKnowledgeGraphMock,
  fetchContentDetailMock,
  exportAdminContentMock,
  downloadTextFileMock,
  navigateMock,
} = vi.hoisted(() => ({
  useContentMock: vi.fn(),
  useContentDetailMock: vi.fn(),
  useSaveContentMock: vi.fn(),
  useDeleteContentMock: vi.fn(),
  usePrepareContentReleaseMock: vi.fn(),
  useTriggerContentReleaseMock: vi.fn(),
  useVerifyContentReleaseMock: vi.fn(),
  useReconcileContentReleaseMock: vi.fn(),
  useCancelContentReleaseMock: vi.fn(),
  useRecordSocialShareMock: vi.fn(),
  useLatestContentReleaseMock: vi.fn(),
  useContentVersionMock: vi.fn(),
  useContentVersionHistoryMock: vi.fn(),
  useGraphHealthMock: vi.fn(),
  useKnowledgeGraphMock: vi.fn(),
  fetchContentDetailMock: vi.fn(),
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
  useContentDetail: useContentDetailMock,
  useSaveContent: useSaveContentMock,
  useDeleteContent: useDeleteContentMock,
  usePrepareContentRelease: usePrepareContentReleaseMock,
  useTriggerContentRelease: useTriggerContentReleaseMock,
  useVerifyContentRelease: useVerifyContentReleaseMock,
  useReconcileContentRelease: useReconcileContentReleaseMock,
  useCancelContentRelease: useCancelContentReleaseMock,
  useRecordSocialShare: useRecordSocialShareMock,
  useLatestContentRelease: useLatestContentReleaseMock,
  useContentVersion: useContentVersionMock,
  useContentVersionHistory: useContentVersionHistoryMock,
  useGraphHealth: useGraphHealthMock,
  useKnowledgeGraph: useKnowledgeGraphMock,
  fetchContentDetail: fetchContentDetailMock,
  exportAdminContent: exportAdminContentMock,
  downloadTextFile: downloadTextFileMock,
  fetchContentVersionDetail: vi.fn(),
  fetchContentVersionDiff: vi.fn(),
}));

const BASE_RAW = "---\ntitle: 测试文章\nsummary: 简短摘要\nvisibility: draft\n---\n\n# 初始正文\n";

function renderDetail(slug = "demo-post") {
  const router = createMemoryRouter(
    [
      { path: "/content/:slug", element: <ContentDetailPage /> },
      { path: "/content", element: <div>LIST_PAGE</div> },
    ],
    { initialEntries: [`/content/${slug}`] },
  );
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  clearAdminUiEvents();
  useContentMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: {
      data: [
        {
          id: "demo-post",
          slug: "demo-post",
          title: "测试文章",
          type: "knowledge",
          group: "article",
          stage: "live",
          visibility: "public",
          missing: [],
          dirty: false,
          series: "设计思考",
          seriesOrder: 2,
          publication: { currentPublicHash: "hash-pub", publishedHash: "hash-pub", verifiedAt: null, indexedHash: "hash-pub", latestAttemptStage: null },
          updatedAt: "2026-11-23T10:00:00.000Z",
        },
        {
          id: "first-post",
          slug: "first-post",
          title: "首篇",
          type: "knowledge",
          group: "article",
          stage: "live",
          visibility: "public",
          missing: [],
          dirty: false,
          series: "设计思考",
          seriesOrder: 1,
          publication: { currentPublicHash: "hash-0", publishedHash: "hash-0", verifiedAt: null, indexedHash: "hash-0", latestAttemptStage: null },
          updatedAt: "2026-11-20T10:00:00.000Z",
        },
      ],
      total: 2,
      generatedAt: "2026-11-23T10:00:00.000Z",
      gitAvailable: true,
      publicationAvailable: true,
    },
    refetch: vi.fn(),
  });
  useContentDetailMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: {
      data: {
        id: "demo-post",
        slug: "demo-post",
        title: "测试文章",
        type: "knowledge",
        raw: BASE_RAW,
        hash: "hash-1",
        updatedAt: "2026-11-23T10:00:00.000Z",
      },
    },
    refetch: vi.fn(),
  });
  useSaveContentMock.mockReturnValue({
    isPending: false,
    mutateAsync: vi.fn(async ({ raw }: { raw: string }) => ({ slug: "demo-post", raw, hash: "hash-2" })),
  });
  useDeleteContentMock.mockReturnValue({
    isPending: false,
    mutateAsync: vi.fn(async () => ({ ok: true, slug: "demo-post", scope: "local-draft", message: "已删除本地草稿" })),
  });
  exportAdminContentMock.mockResolvedValue({ slug: "demo-post", ext: ".md", sha256: "hash-1", raw: BASE_RAW, updatedAt: "2026-11-23T10:00:00.000Z" });
  usePrepareContentReleaseMock.mockReturnValue({
    isPending: false,
    mutateAsync: vi.fn(async () => ({ id: "rel-1", stage: "PREPARED" })),
  });
  useTriggerContentReleaseMock.mockReturnValue({
    isPending: false,
    mutateAsync: vi.fn(async () => ({ ok: true })),
  });
  useVerifyContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
  useReconcileContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
  useCancelContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
  useRecordSocialShareMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ ok: true })) });
  useLatestContentReleaseMock.mockReturnValue({ data: null, refetch: vi.fn() });
  useContentVersionMock.mockReturnValue({
    data: { workingHash: "hash-1", publishedHash: null, indexedHash: null },
    refetch: vi.fn(),
  });
  useContentVersionHistoryMock.mockReturnValue({ isPending: false, isError: false, data: { slug: "demo-post", versions: [] }, refetch: vi.fn() });
  useGraphHealthMock.mockReturnValue({ isPending: false, isError: false, data: { issues: [], hubs: [], totals: { notes: 2, linkEdges: 1, isolatedNotes: 0 } }, refetch: vi.fn() });
  useKnowledgeGraphMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: {
      generatedAt: "2026-11-28T00:00:00.000Z",
      seed: 1,
      nodes: [
        { id: "note:demo-post", kind: "note", slug: "demo-post", title: "测试文章", date: "", updated: "", created: "", hall: "", type: "", form: "", domain: "", series: "", seriesOrder: null, tags: [], summary: "", totalDegree: 0, linkDegree: 0, inDegree: 0, outDegree: 0 },
        { id: "note:first-post", kind: "note", slug: "first-post", title: "首篇", date: "", updated: "", created: "", hall: "", type: "", form: "", domain: "", series: "", seriesOrder: null, tags: [], summary: "", totalDegree: 0, linkDegree: 0, inDegree: 0, outDegree: 0 },
      ],
      edges: [{ source: "note:first-post", target: "note:demo-post", kind: "link" }],
    },
    refetch: vi.fn(),
  });
});

describe("ContentDetailPage（纯净单画布 + 一键自动编排发布 + 按需抽屉）", () => {
  it("无 9-Tab 干扰、无原始 YAML 墙：只露出标题框与纯正文画布，支持预览与保存", async () => {
    renderDetail();
    const titleInput = screen.getByLabelText("文章标题") as HTMLInputElement;
    const editor = screen.getByLabelText("文章正文") as HTMLTextAreaElement;
    expect(titleInput.value).toBe("测试文章");
    expect(editor.value).toBe("# 初始正文\n");
    expect(editor.value).not.toContain("visibility:");
    expect(screen.queryByText("发布清单")).toBeNull();

    // 切换预览
    fireEvent.click(screen.getByRole("tab", { name: "预览" }));
    expect(screen.getByRole("heading", { name: "初始正文" })).toBeTruthy();

    // 切回编辑并修改标题与正文 → 露出主按钮「保存」
    fireEvent.click(screen.getByRole("tab", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("文章标题"), { target: { value: "改后标题" } });
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "# 初始正文\n\n新段落" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeTruthy());
  });

  it("KLM ≤ 3 步一键发布：草稿自动转正 visibility: public，再串行 save → prepare → release", async () => {
    const order: string[] = [];
    let savedPayload = "";
    useSaveContentMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async ({ raw }: { raw: string }) => {
        order.push("save");
        savedPayload = raw;
        return { slug: "demo-post", raw, hash: "hash-2" };
      }),
    });
    usePrepareContentReleaseMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async (input: { versionNote: string }) => {
        order.push(`prepare:${input.versionNote}`);
        return { id: "rel-99", stage: "PREPARED" };
      }),
    });
    useTriggerContentReleaseMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async (input: { releaseId: string }) => {
        order.push(`release:${input.releaseId}`);
        return { ok: true };
      }),
    });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    expect(screen.getByText(/当前为草稿，发布上线时将自动转为公开可见/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/补充一线案例/), { target: { value: "补充一线案例" } });
    fireEvent.click(screen.getByRole("button", { name: "发布上线" }));

    await waitFor(() =>
      expect(order).toEqual(["save", "prepare:补充一线案例", "release:rel-99"]),
    );
    expect(savedPayload).toContain("visibility: public");
    expect(getAdminUiEvents().map((e) => e.event)).toContain("publish.flow_completed");
  });

  it("保存撞 CAS 409 时按需弹出双栏冲突解决，支持采用远端版本", async () => {
    useSaveContentMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn().mockRejectedValue(new ApiError("conflict", "外部已修改", 409)),
    });
    fetchContentDetailMock.mockResolvedValue({
      slug: "demo-post",
      raw: "---\ntitle: 测试文章\n---\n\n# 远端新版\n",
      hash: "hash-remote",
    });

    renderDetail();
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "# 初始正文\n本地改动" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("检测到外部更新冲突")).toBeTruthy();
    expect(screen.getByText(/远端新版/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "采用远端版本" }));
    expect((screen.getByLabelText("文章正文") as HTMLTextAreaElement).value).toContain("远端新版");
  });

  it("未保存修改点击离开时弹出离页拦截对话框", async () => {
    renderDetail();
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "# 初始正文\n未保存" } });
    fireEvent.click(screen.getByRole("link", { name: "返回文章列表" }));
    expect(await screen.findByText("有未保存的改动")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "留下继续编辑" }));
    expect(screen.queryByText("LIST_PAGE")).toBeNull();
  });

  it("点击「选项」按需展开右侧抽屉并支持元信息/历史/宣发切换", async () => {
    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    expect(await screen.findByText("文章选项")).toBeTruthy();
    expect(screen.getByLabelText("公开摘要")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "历史" }));
    expect(screen.getByText(/还没有公开发布过版本/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "宣发" }));
    expect(screen.getByRole("button", { name: "复制全文案" })).toBeTruthy();
  });

  it("超时旧 VERIFYING 绝不锁死发布按钮，且已发布文章修改中绝不谎称已在线上确证", () => {
    useLatestContentReleaseMock.mockReturnValue({
      data: { id: "rel-old", stage: "VERIFYING", updatedAt: "2026-11-20T00:00:00.000Z" },
      refetch: vi.fn(),
    });
    const { unmount } = renderDetail();
    const republishBtn = screen.getByRole("button", { name: "重新发布" }) as HTMLButtonElement;
    expect(republishBtn.disabled).toBe(false);
    expect(screen.getByText(/上次发布超时未确证/)).toBeTruthy();
    unmount();

    useLatestContentReleaseMock.mockReturnValue({
      data: { id: "rel-ok", stage: "PUBLISHED", updatedAt: new Date().toISOString() },
      refetch: vi.fn(),
    });
    renderDetail();
    // 平时已发布文章 0 像素状态条；编辑成脏态时更绝不显示「已在线上确证」
    expect(screen.queryByText("已在线上确证")).toBeNull();
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "未保存修改" } });
    expect(screen.queryByText("已在线上确证")).toBeNull();
  });

  it("点击「立即核对」未确证时明确回报原因（不静默空点），私密文章发布前必须先点「转为公开」", async () => {
    const verifyMutate = vi.fn(async () => ({ verified: false, reason: "online-hash-not-confirmed" }));
    useVerifyContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: verifyMutate });
    useLatestContentReleaseMock.mockReturnValue({
      data: { id: "rel-old", stage: "VERIFYING", updatedAt: "2026-11-20T00:00:00.000Z" },
      refetch: vi.fn(),
    });
    const { unmount } = renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "立即核对" }));
    expect(await screen.findByText(/online-hash-not-confirmed/)).toBeTruthy();
    unmount();

    useLatestContentReleaseMock.mockReturnValue({ data: null, refetch: vi.fn() });
    useContentDetailMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: {
          id: "priv-post",
          slug: "priv-post",
          title: "私密文章",
          type: "knowledge",
          raw: "---\ntitle: 私密文章\nsummary: 私密摘要\nvisibility: private\n---\n\n私密正文\n",
          hash: "hash-p",
          updatedAt: "2026-11-23T10:00:00.000Z",
        },
      },
      refetch: vi.fn(),
    });
    renderDetail("priv-post");
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    fireEvent.change(screen.getByPlaceholderText(/补充一线案例/), { target: { value: "尝试发布" } });
    const submitBtn = screen.getByRole("button", { name: "发布上线" }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "转为公开" }));
    expect(submitBtn.disabled).toBe(false);
  });

  it("按 currentPublicHash 同源比对显示「重新发布」次按钮，二次发布绑定新 ID 不瞬闪旧确证，并显式提示孤儿 PREPARED", async () => {
    useContentVersionMock.mockReturnValue({
      data: { workingHash: "hash-file-raw", currentPublicHash: "hash-pub-1", publishedHash: null, indexedHash: "hash-pub-1" },
      refetch: vi.fn(),
    });
    const { unmount } = renderDetail();
    const republishBtn = screen.getByRole("button", { name: "重新发布" });
    expect(republishBtn.className).toBe("btn");
    unmount();

    // 二次发布绑定 publishedReleaseId：旧 PUBLISHED 记录在 refetch 切换前绝不误触发「已在线上确证」
    useContentDetailMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: {
          id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge",
          raw: "---\ntitle: 测试文章\nsummary: 简短摘要\nvisibility: public\n---\n\n# 已公开正文\n",
          hash: "hash-1", updatedAt: "2026-11-23T10:00:00.000Z",
        },
      },
      refetch: vi.fn(),
    });
    useLatestContentReleaseMock.mockReturnValue({
      data: { id: "rel-old", stage: "PUBLISHED", updatedAt: "2026-11-23T09:00:00.000Z" },
      refetch: vi.fn(),
    });
    usePrepareContentReleaseMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async () => ({ id: "rel-new", stage: "PREPARED" })),
    });
    const r2 = renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "重新发布" }));
    fireEvent.change(screen.getByPlaceholderText(/补充一线案例/), { target: { value: "二次修订" } });
    fireEvent.click(screen.getByRole("button", { name: "发布上线" }));
    await waitFor(() => expect(screen.getByText(/正在自动等待线上确证/)).toBeTruthy());
    expect(screen.queryByText("已在线上确证")).toBeNull();
    expect(screen.queryByRole("link", { name: /打开文章/ })).toBeNull();
    r2.unmount();

    // 孤儿 PREPARED 发布单可见并支持取消，绝不误报已上线
    useLatestContentReleaseMock.mockReturnValue({
      data: { id: "rel-prep", stage: "PREPARED", updatedAt: "2026-11-23T09:30:00.000Z" },
      refetch: vi.fn(),
    });
    renderDetail();
    expect(screen.getByText(/存在未推送的待发布单/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消发布单" })).toBeTruthy();
    expect(screen.queryByText("已在线上确证")).toBeNull();
  });

  it("已上线文章在存在未上线本地改动（含已保存未发布）时露出「放弃本地修改（恢复线上版）」，且元信息抽屉支持导出 Markdown", async () => {
    const deleteMutate = vi.fn(async () => ({
      ok: true,
      slug: "demo-post",
      scope: "discard-draft",
      message: "已放弃未上线修改，恢复为线上版本",
    }));
    useDeleteContentMock.mockReturnValue({ isPending: false, mutateAsync: deleteMutate });
    useContentVersionMock.mockReturnValue({
      data: { workingHash: "local-saved", currentPublicHash: "pub-new", publishedHash: "pub-old", indexedHash: "pub-old" },
      refetch: vi.fn(),
    });
    fetchContentDetailMock.mockResolvedValue({
      id: "demo-post",
      slug: "demo-post",
      title: "测试文章",
      type: "knowledge",
      raw: "---\ntitle: 测试文章\nsummary: 简短摘要\nvisibility: public\n---\n\n# 线上原版\n",
      hash: "hash-restored",
      updatedAt: "2026-11-24T00:00:00.000Z",
    });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    fireEvent.click(screen.getByRole("button", { name: /导出 Markdown/ }));
    await waitFor(() => expect(exportAdminContentMock).toHaveBeenCalledWith("demo-post"));
    expect(downloadTextFileMock).toHaveBeenCalledWith("demo-post.md", BASE_RAW, "text/markdown;charset=utf-8");

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByText(/删除将同时移除 GitHub/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /放弃本地修改（恢复线上版）/ }));
    await waitFor(() => expect(deleteMutate).toHaveBeenCalledWith({ slug: "demo-post", mode: "discard-draft" }));
    await waitFor(() => expect((screen.getByLabelText("文章正文") as HTMLTextAreaElement).value).toContain("线上原版"));
  });

  it("已上线 v1 无改动点重新发布给出诚实提示与续写入口；改过正文则提示将生成 v2", () => {
    useContentVersionMock.mockReturnValue({
      data: { workingHash: "hash-1", currentPublicHash: "hash-pub-1", publishedHash: "hash-pub-1", indexedHash: "hash-pub-1" },
      refetch: vi.fn(),
    });
    useContentVersionHistoryMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: { slug: "demo-post", versions: [{ version: 1, contentHash: "c1", note: "初版", publishedAt: "2026-11-23T00:00:00.000Z", releaseId: "r1" }] },
      refetch: vi.fn(),
    });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "重新发布" }));
    expect(screen.getByText(/当前已是线上 v1 且正文无改动：直接发布不会生成新版本/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "续写下一篇" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "# 修改后的正文" } });
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    expect(screen.getByText(/上线确证后将生成 v2（v1 永久保留在版本历史中）/)).toBeTruthy();
  });

  it("支持「续写下一篇」自动继承系列并递增顺序、预埋前文双链且不生成 related，以及抽屉无损修改所属系列", async () => {
    const saveMutate = vi.fn(async ({ slug, raw }: { slug: string; raw: string }) => ({ slug, raw, hash: "hash-new" }));
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: saveMutate });
    useContentDetailMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        data: {
          id: "demo-post",
          slug: "demo-post",
          title: "测试文章",
          type: "knowledge",
          raw: "---\ntitle: 测试文章\nsummary: 简短摘要\nseries: 设计思考\nseriesOrder: 2\nhall: lab\nvisibility: public\n---\n\n# 原文\n",
          hash: "hash-1",
          updatedAt: "2026-11-23T10:00:00.000Z",
        },
      },
      refetch: vi.fn(),
    });

    renderDetail();
    // 抽屉修改所属系列，保留空格并真实保存写回 YAML
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    const seriesInput = screen.getByLabelText("所属系列（可选）") as HTMLInputElement;
    expect(seriesInput.value).toBe("设计思考");
    fireEvent.change(seriesInput, { target: { value: "新系列 " } });
    expect(seriesInput.value).toBe("新系列 ");
    fireEvent.change(seriesInput, { target: { value: "设计思考" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(saveMutate).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ slug: "demo-post", raw: expect.stringContaining('series: "设计思考"') }),
      ),
    );

    // 从抽屉触发续写下一篇
    fireEvent.click(screen.getByRole("button", { name: "续写下一篇" }));
    expect(screen.getByText(/将自动排为「设计思考」第 3 篇，并在开头链接 \[\[demo-post\]\]/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("输入续篇标题"), { target: { value: "Design Principles" } });
    fireEvent.click(screen.getByRole("button", { name: "创建草稿并写作" }));

    await waitFor(() =>
      expect(saveMutate).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          slug: "design-principles",
          expectedHash: null,
          raw: expect.stringMatching(/hall: lab[\s\S]*series: "设计思考"[\s\S]*seriesOrder: 3[\s\S]*承接自 \[\[demo-post\|测试文章\]\]。/),
        }),
      ),
    );
    const createdRaw = saveMutate.mock.calls[1]![0].raw as string;
    expect(createdRaw).not.toContain("related:");
    expect(navigateMock).toHaveBeenCalledWith("/content/design-principles");
  });

  it("支持正文 [[ 双链补全、元信息修改 AI 使用许可，以及「脉络」抽屉查看入链/出链/幽灵并跳转新建", async () => {
    const saveMutate = vi.fn(async ({ raw }: { raw: string }) => ({ slug: "demo-post", raw, hash: "hash-ai" }));
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: saveMutate });
    renderDetail();

    const editor = screen.getByLabelText("文章正文") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "参考 [[fir", selectionStart: 9 } });
    expect(await screen.findByRole("listbox", { name: "双链文章补全" })).toBeTruthy();
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.value).toBe("参考 [[first-post]]");

    // 输入未成篇幽灵 [[missing-note]] 供脉络抽屉检测
    fireEvent.change(editor, { target: { value: "参考 [[first-post]] 与 [[missing-note]]", selectionStart: 36 } });
    fireEvent.keyDown(editor, { key: "Escape" });

    // 元信息改 AI 使用许可
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    fireEvent.change(screen.getByLabelText("AI 使用许可"), { target: { value: "AI-4" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saveMutate).toHaveBeenCalledWith(expect.objectContaining({
      raw: expect.stringContaining("  level: AI-4\n  readable: true\n  citable: true\n  actionable: true"),
    })));

    // 切换到「脉络」抽屉：可见入链 first-post、出链 first-post、未成篇幽灵 missing-note
    fireEvent.click(screen.getByRole("button", { name: "脉络" }));
    expect(screen.getByText(/入链 · 被谁引用（1）/)).toBeTruthy();
    expect(screen.getByText(/出链 · 本文引用（1）/)).toBeTruthy();
    expect(screen.getByText("[[missing-note]]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /新建此篇/ }));
    expect(navigateMock).toHaveBeenCalledWith("/content?new=missing-note");
  });

  it("孤岛文章打开「脉络」抽屉只展示单条引导，隐藏冗余 0 计数列表", () => {
    useGraphHealthMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: { issues: [{ kind: "orphan", slug: "demo-post", title: "测试文章", detail: "孤岛" }], hubs: [], totals: { notes: 2, linkEdges: 0, isolatedNotes: 1 } },
      refetch: vi.fn(),
    });
    useKnowledgeGraphMock.mockReturnValue({
      isPending: false, isError: false,
      data: { generatedAt: "2026-11-28T00:00:00.000Z", seed: 1, nodes: [], edges: [] },
      refetch: vi.fn(),
    });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    fireEvent.click(screen.getByRole("button", { name: "脉络" }));
    expect(screen.getByText(/孤岛文章：暂无正文双链/)).toBeTruthy();
    expect(screen.queryByText(/入链 · 被谁引用/)).toBeNull();
    expect(screen.queryByText(/出链 · 本文引用/)).toBeNull();
    expect(screen.queryByText(/未成篇幽灵/)).toBeNull();
  });
});
