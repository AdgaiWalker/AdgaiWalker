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
  useDeleteContentVersionTagMock,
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
  useDeleteContentVersionTagMock: vi.fn(),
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
  useDeleteContentVersionTag: useDeleteContentVersionTagMock,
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

const BASE_RAW = "---\ntitle: 测试文章\nsummary: 测试文章 · demo-post\nvisibility: draft\n---\n\n# 初始正文\n\n这是自动提炼的首段，谈论 #极简 与 #AI 。\n";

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
          id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", group: "article",
          stage: "live", visibility: "public", missing: [], dirty: false, series: "设计思考", seriesOrder: 2,
          publication: { currentPublicHash: "hash-pub", publishedHash: "hash-pub", verifiedAt: null, indexedHash: "hash-pub", latestAttemptStage: null },
          updatedAt: "2026-11-23T10:00:00.000Z",
        },
        {
          id: "first-post", slug: "first-post", title: "首篇", type: "knowledge", group: "article",
          stage: "live", visibility: "public", missing: [], dirty: false, series: "设计思考", seriesOrder: 1,
          publication: { currentPublicHash: "hash-0", publishedHash: "hash-0", verifiedAt: null, indexedHash: "hash-0", latestAttemptStage: null },
          updatedAt: "2026-11-20T10:00:00.000Z",
        },
      ],
      total: 2, generatedAt: "2026-11-23T10:00:00.000Z", gitAvailable: true, publicationAvailable: true,
    },
    refetch: vi.fn(),
  });
  useContentDetailMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: {
      data: { id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", raw: BASE_RAW, hash: "hash-1", updatedAt: "2026-11-23T10:00:00.000Z" },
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
  usePrepareContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ id: "rel-1", stage: "PREPARED" })) });
  useTriggerContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ ok: true })) });
  useVerifyContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
  useReconcileContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
  useCancelContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
  useDeleteContentVersionTagMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ ok: true, slug: "demo-post", versions: [] })) });
  useRecordSocialShareMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn(async () => ({ ok: true })) });
  useLatestContentReleaseMock.mockReturnValue({ data: null, refetch: vi.fn() });
  useContentVersionMock.mockReturnValue({ data: { workingHash: "hash-1", publishedHash: null, indexedHash: null }, refetch: vi.fn() });
  useContentVersionHistoryMock.mockReturnValue({ isPending: false, isError: false, data: { slug: "demo-post", versions: [] }, refetch: vi.fn() });
  useGraphHealthMock.mockReturnValue({ isPending: false, isError: false, data: { issues: [], hubs: [], totals: { notes: 2, linkEdges: 1, isolatedNotes: 0 } }, refetch: vi.fn() });
  useKnowledgeGraphMock.mockReturnValue({
    isPending: false,
    isError: false,
    data: {
      generatedAt: "2026-11-28T00:00:00.000Z", seed: 1,
      nodes: [
        { id: "note:demo-post", kind: "note", slug: "demo-post", title: "测试文章", date: "", updated: "", created: "", hall: "", type: "", form: "", domain: "", series: "", seriesOrder: null, tags: [], summary: "", totalDegree: 0, linkDegree: 0, inDegree: 0, outDegree: 0 },
        { id: "note:first-post", kind: "note", slug: "first-post", title: "首篇", date: "", updated: "", created: "", hall: "", type: "", form: "", domain: "", series: "", seriesOrder: null, tags: [], summary: "", totalDegree: 0, linkDegree: 0, inDegree: 0, outDegree: 0 },
      ],
      edges: [{ source: "note:first-post", target: "note:demo-post", kind: "link" }],
    },
    refetch: vi.fn(),
  });
});

describe("ContentDetailPage（唯一实时画布 + 一键更新上线 + 里程碑 Tag 模型）", () => {
  it("彻底去掉编辑/预览双Tab与复杂选项表单，只留标题框与纯正文画布", async () => {
    renderDetail();
    const titleInput = screen.getByLabelText("文章标题") as HTMLInputElement;
    const editor = screen.getByLabelText("文章正文") as HTMLTextAreaElement;
    expect(titleInput.value).toBe("测试文章");
    expect(editor.value).toContain("# 初始正文");
    expect(editor.value).not.toContain("visibility:");
    expect(screen.queryByRole("tab", { name: "预览" })).toBeNull();
    expect(screen.queryByLabelText("公开摘要")).toBeNull();

    fireEvent.change(titleInput, { target: { value: "改后标题" } });
    fireEvent.change(editor, { target: { value: "# 初始正文\n\n新段落 #效率" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeTruthy());
  });

  it("零弹窗一键上线：自动抽取摘要与正文 #标签、转正公开，再串行 save → prepare(无必填note) → release", async () => {
    const order: string[] = [];
    let savedPayload = "";
    useSaveContentMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async ({ raw }: { raw: string }) => { order.push("save"); savedPayload = raw; return { slug: "demo-post", raw, hash: "hash-2" }; }),
    });
    usePrepareContentReleaseMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async (input: { versionNote?: string }) => { order.push(`prepare:${input.versionNote ?? "inplace"}`); return { id: "rel-99", stage: "PREPARED" }; }),
    });
    useTriggerContentReleaseMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async (input: { releaseId: string }) => { order.push(`release:${input.releaseId}`); return { ok: true }; }),
    });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "发布上线" }));
    await waitFor(() => expect(order).toEqual(["save", "prepare:inplace", "release:rel-99"]));
    expect(savedPayload).toContain("visibility: public");
    expect(savedPayload).toContain("这是自动提炼的首段，谈论 #极简 与 #AI");
    expect(savedPayload).toContain('"极简"');
    expect(getAdminUiEvents().map((e) => e.event)).toContain("publish.flow_completed");
  });

  it("选项菜单支持发新版本 Tag（显式封存）、私密 ↔ AI-1 单开关、历史版本查看与删除测试标签", async () => {
    const prepareMutate = vi.fn(async () => ({ id: "rel-tag", stage: "PREPARED" }));
    usePrepareContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: prepareMutate });
    useContentVersionMock.mockReturnValue({ data: { workingHash: "hash-1", currentPublicHash: "hash-pub", publishedHash: "hash-pub", indexedHash: "hash-pub" }, refetch: vi.fn() });
    const delTagMutate = vi.fn(async () => ({ ok: true, slug: "demo-post", versions: [] }));
    useDeleteContentVersionTagMock.mockReturnValue({ isPending: false, mutateAsync: delTagMutate });
    useContentVersionHistoryMock.mockReturnValue({
      isPending: false, isError: false,
      data: {
        slug: "demo-post",
        versions: [
          { version: 2, contentHash: "c2", note: "测试版", publishedAt: "2026-11-24T00:00:00Z", releaseId: "r2" },
          { version: 1, contentHash: "c1", note: "首版", publishedAt: "2026-11-23T00:00:00Z", releaseId: "r1" },
        ],
      },
      refetch: vi.fn(),
    });

    renderDetail();
    // 主按钮显示「更新上线」
    expect(screen.getByRole("button", { name: "更新上线" })).toBeTruthy();

    // 封存版本弹窗
    fireEvent.click(screen.getByRole("button", { name: /封存版本 v3/ }));
    fireEvent.change(screen.getByPlaceholderText(/重构核心观点/), { target: { value: "补充实战案例" } });
    fireEvent.click(screen.getByRole("button", { name: "封存 v3" }));
    await waitFor(() => expect(prepareMutate).toHaveBeenCalledWith(expect.objectContaining({ versionNote: "补充实战案例", createVersionTag: true })));

    // 设为私密后再一键上线被拦截，必须先点「转为公开草稿」
    fireEvent.click(screen.getByRole("button", { name: "设为私密" }));
    fireEvent.click(screen.getByRole("button", { name: "更新上线" }));
    expect(await screen.findByText(/当前为私密文章/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "转为公开草稿" }));

    // 历史版本抽屉可删除测试版本标签
    fireEvent.click(screen.getByRole("button", { name: /历史版本/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "删标签" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "确认删 v2" }));
    await waitFor(() => expect(delTagMutate).toHaveBeenCalledWith(2));
  });

  it("保存撞 CAS 409 时按需弹出双栏冲突解决，支持采用远端版本", async () => {
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn().mockRejectedValue(new ApiError("conflict", "外部已修改", 409)) });
    fetchContentDetailMock.mockResolvedValue({ slug: "demo-post", raw: "---\ntitle: 测试文章\n---\n\n# 远端新版\n", hash: "hash-remote" });

    renderDetail();
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "# 初始正文\n本地改动" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("检测到外部更新冲突")).toBeTruthy();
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

  it("超时旧 VERIFYING 绝不锁死按钮；正文 [[ 补全与页尾「脉络与双向链接」正常联动", async () => {
    const verifyMutate = vi.fn(async () => ({ verified: false, reason: "online-hash-not-confirmed" }));
    useVerifyContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: verifyMutate });
    useLatestContentReleaseMock.mockReturnValue({ data: { id: "rel-old", stage: "VERIFYING", updatedAt: "2026-11-20T00:00:00.000Z" }, refetch: vi.fn() });

    renderDetail();
    expect(screen.getByText(/上次发布超时未确证/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "立即核对" }));
    expect(await screen.findByText(/online-hash-not-confirmed/)).toBeTruthy();

    const editor = screen.getByLabelText("文章正文") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "参考 [[fir", selectionStart: 9 } });
    expect(await screen.findByRole("listbox", { name: "双链文章补全" })).toBeTruthy();
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.value).toBe("参考 [[first-post]]");

    fireEvent.change(editor, { target: { value: "参考 [[first-post]] 与 [[missing-note]]", selectionStart: 36 } });
    expect(screen.getByText(/入链 · 被谁引用（1）/)).toBeTruthy();
    expect(screen.getByText("[[missing-note]]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /新建此篇/ }));
    expect(navigateMock).toHaveBeenCalledWith("/content?new=missing-note");
  });

  it("支持「续写下一篇」、导出 Markdown 与「放弃本地修改（恢复线上版）」", async () => {
    const saveMutate = vi.fn(async ({ slug, raw }: { slug: string; raw: string }) => ({ slug, raw, hash: "hash-new" }));
    useSaveContentMock.mockReturnValue({ isPending: false, mutateAsync: saveMutate });
    const deleteMutate = vi.fn(async () => ({ ok: true, slug: "demo-post", scope: "discard-draft", message: "已放弃未上线修改，恢复为线上版本" }));
    useDeleteContentMock.mockReturnValue({ isPending: false, mutateAsync: deleteMutate });
    useContentVersionMock.mockReturnValue({ data: { workingHash: "local-saved", currentPublicHash: "pub-new", publishedHash: "pub-old", indexedHash: "pub-old" }, refetch: vi.fn() });
    fetchContentDetailMock.mockResolvedValue({ id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", raw: "---\ntitle: 测试文章\nsummary: 原\nvisibility: public\n---\n\n# 线上原版\n", hash: "hash-restored", updatedAt: "2026-11-24T00:00:00.000Z" });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "导出 Markdown" }));
    await waitFor(() => expect(exportAdminContentMock).toHaveBeenCalledWith("demo-post"));
    expect(downloadTextFileMock).toHaveBeenCalledWith("demo-post.md", BASE_RAW, "text/markdown;charset=utf-8");

    fireEvent.click(screen.getByRole("button", { name: "还原线上版" }));
    await waitFor(() => expect(deleteMutate).toHaveBeenCalledWith({ slug: "demo-post", mode: "discard-draft" }));
    await waitFor(() => expect((screen.getByLabelText("文章正文") as HTMLTextAreaElement).value).toContain("线上原版"));

    fireEvent.click(screen.getByRole("button", { name: "续写下一篇" }));
    expect((screen.getByLabelText("公开栏目", { selector: "dialog select" }) as HTMLSelectElement).value).toBe("see");
    fireEvent.change(screen.getByLabelText("公开栏目", { selector: "dialog select" }), { target: { value: "use" } });
    fireEvent.change(screen.getByPlaceholderText("输入续篇标题"), { target: { value: "Design Principles" } });
    fireEvent.click(screen.getByRole("button", { name: "创建草稿并写作" }));
    await waitFor(() =>
      expect(saveMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "design-principles",
          expectedHash: null,
          raw: expect.stringMatching(/type: knowledge[\s\S]*hall: condition/),
        }),
      ),
    );
    expect(navigateMock).toHaveBeenCalledWith("/content/design-principles");
  });

  it("轻量元信息条支持修改栏目、系列（自动计算与清空 seriesOrder）与摘要", async () => {
    const savedPayloads: string[] = [];
    useSaveContentMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async ({ raw }: { raw: string }) => { savedPayloads.push(raw); return { slug: "demo-post", raw, hash: "hash-2" }; }),
    });

    renderDetail();
    const placementSelect = screen.getByLabelText("公开栏目") as HTMLSelectElement;
    const seriesInput = screen.getByLabelText("所属系列") as HTMLInputElement;
    const summaryInput = screen.getByLabelText("文章摘要") as HTMLInputElement;
    expect(placementSelect.value).toBe("see");
    expect(summaryInput.value).toBe("");

    fireEvent.change(placementSelect, { target: { value: "make-idea" } });
    fireEvent.change(seriesInput, { target: { value: "设计思考" } });
    fireEvent.change(summaryInput, { target: { value: "人工精炼的一句话摘要" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(savedPayloads).toHaveLength(1));
    expect(savedPayloads[0]).toContain("type: idea");
    expect(savedPayloads[0]).toContain("hall: showcase");
    expect(savedPayloads[0]).toContain('series: "设计思考"');
    expect(savedPayloads[0]).toContain("seriesOrder: 2");
    expect(savedPayloads[0]).toContain('summary: "人工精炼的一句话摘要"');

    fireEvent.change(seriesInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(savedPayloads).toHaveLength(2));
    expect(savedPayloads[1]).not.toContain("series:");
    expect(savedPayloads[1]).not.toContain("seriesOrder:");
  });

  it("新鲜 VERIFYING 锁定发布与 ⌘⇧P、显示分阶段进度，且 45 秒后才展示「立即核对」；复用在途发布单时不重复 trigger", async () => {
    const recent10s = new Date(Date.now() - 10_000).toISOString();
    useLatestContentReleaseMock.mockReturnValue({ data: { id: "rel-fresh", stage: "VERIFYING", updatedAt: recent10s }, refetch: vi.fn() });
    const prepareMutate = vi.fn(async () => ({ id: "rel-fresh", stage: "VERIFYING" }));
    const triggerMutate = vi.fn(async () => ({ ok: true }));
    usePrepareContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: prepareMutate });
    useTriggerContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: triggerMutate });

    const { rerender } = renderDetail();
    const pubBtn = screen.getByRole("button", { name: "上线核验中…" }) as HTMLButtonElement;
    expect(pubBtn.disabled).toBe(true);
    expect(screen.getByText(/② 已推送 GitHub，正在等待线上构建生效（已等 \d+s，通常 45–70 秒，可安全离开本页）/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "立即核对" })).toBeNull();

    // 快捷键 ⌘⇧P 在在途阶段被锁
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true });
    expect(prepareMutate).not.toHaveBeenCalled();

    // 超过 45 秒后出现「立即核对」
    const recent50s = new Date(Date.now() - 50_000).toISOString();
    useLatestContentReleaseMock.mockReturnValue({ data: { id: "rel-fresh", stage: "VERIFYING", updatedAt: recent50s }, refetch: vi.fn() });
    rerender(
      <RouterProvider
        router={createMemoryRouter(
          [{ path: "/content/:slug", element: <ContentDetailPage /> }],
          { initialEntries: ["/content/demo-post"] },
        )}
      />,
    );
    expect(screen.getByRole("button", { name: "立即核对" })).toBeTruthy();

    // 当存在脏改解锁发布且 prepare 返回非 PREPARED（如复用在途单）时，跳过 trigger
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "新内容" } });
    const unlockedBtn = screen.getByRole("button", { name: "发布上线" }) as HTMLButtonElement;
    expect(unlockedBtn.disabled).toBe(false);
    fireEvent.click(unlockedBtn);
    await waitFor(() => expect(prepareMutate).toHaveBeenCalledTimes(1));
    expect(triggerMutate).not.toHaveBeenCalled();
  });
});
