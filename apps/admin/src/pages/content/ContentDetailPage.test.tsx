import { forwardRef, useImperativeHandle, useRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/http";
import { clearAdminUiEvents, getAdminUiEvents } from "../../api/telemetry";
import { makeExportSeriesMock, makeLedgerEntry, mockMutation, mockQuery } from "../../test/fixtures";
import { ContentDetailPage } from "./ContentDetailPage";

const {
  useContentMock,
  useContentDetailMock,
  useSaveContentMock,
  useDeleteContentMock,
  useMutateSeriesMock,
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
  useGoodloopTreeMock,
  usePublishToGoodloopMock,
  useReconcileGoodloopPageMock,
  previewGoodloopPublishMock,
  fetchContentDetailMock,
  exportAdminContentMock,
  downloadTextFileMock,
  navigateMock,
} = vi.hoisted(() => ({
  useContentMock: vi.fn(),
  useContentDetailMock: vi.fn(),
  useSaveContentMock: vi.fn(),
  useDeleteContentMock: vi.fn(),
  useMutateSeriesMock: vi.fn(),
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
  useGoodloopTreeMock: vi.fn(),
  usePublishToGoodloopMock: vi.fn(),
  useReconcileGoodloopPageMock: vi.fn(),
  previewGoodloopPublishMock: vi.fn(),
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
  useMutateSeries: useMutateSeriesMock,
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
  exportSeriesFile: makeExportSeriesMock(exportAdminContentMock, downloadTextFileMock),
  fetchContentVersionDetail: vi.fn(),
  fetchContentVersionDiff: vi.fn(),
  useContentTranslations: () => mockQuery({ slug: "demo", sourceHash: "", items: [] }),
  useContentTranslation: () => mockQuery(undefined),
  useSaveContentTranslation: () => mockMutation(),
  usePublishContentTranslation: () => mockMutation(),
  useDeleteContentTranslation: () => mockMutation(),
  useMediaStorageConfig: () => mockQuery({ mode: "local" }),
}));

vi.mock("../../api/goodloop", async (orig) => {
  const actual = await orig<typeof import("../../api/goodloop")>();
  return {
    ...actual,
    useGoodloopTree: useGoodloopTreeMock,
    usePublishToGoodloop: usePublishToGoodloopMock,
    useReconcileGoodloopPage: useReconcileGoodloopPageMock,
    previewGoodloopPublish: previewGoodloopPublishMock,
  };
});

vi.mock("./LiveMarkdownEditor", () => ({
  LiveMarkdownEditor: forwardRef(function MockEditor(
    {
      value,
      onChange,
      ariaLabel = "文章正文",
      onCursorActivity,
      onSuggestKeyDown,
    }: {
      value: string;
      onChange: (v: string) => void;
      ariaLabel?: string;
      onCursorActivity?: (state: { cursor: number; coords: { top: number; left: number } | null }) => void;
      onSuggestKeyDown?: (event: KeyboardEvent) => boolean;
    },
    ref: React.Ref<{ focus: () => void; replaceRange: (from: number, to: number, insert: string, nextCursor: number) => void; insertMarkdown: (markdown: string) => void }>,
  ) {
    const innerRef = useRef<HTMLTextAreaElement>(null);
    const valRef = useRef(value);
    valRef.current = value;
    useImperativeHandle(
      ref,
      () => ({
        focus: () => innerRef.current?.focus(),
        replaceRange: (from, to, insert, nextCursor) => {
          const cur = valRef.current;
          onChange(cur.slice(0, from) + insert + cur.slice(to));
          queueMicrotask(() => {
            innerRef.current?.focus();
            innerRef.current?.setSelectionRange(nextCursor, nextCursor);
          });
        },
        insertMarkdown: (markdown) => {
          const cur = valRef.current;
          onChange(`${cur.replace(/\s+$/, "")}\n\n${markdown}\n`);
        },
      }),
      [onChange],
    );
    return (
      <textarea
        ref={innerRef}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          const cursor = typeof e.target.selectionStart === "number" ? e.target.selectionStart : e.target.value.length;
          onCursorActivity?.({ cursor, coords: null });
        }}
        onKeyDown={(e) => {
          if (onSuggestKeyDown?.(e.nativeEvent)) e.preventDefault();
        }}
      />
    );
  }),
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
  useContentMock.mockReturnValue(mockQuery({
    data: [
      makeLedgerEntry({ slug: "demo-post", title: "测试文章", series: "设计思考", seriesOrder: 2, publication: { currentPublicHash: "hash-pub", publishedHash: "hash-pub", verifiedAt: null, indexedHash: "hash-pub", latestAttemptStage: null } }),
      makeLedgerEntry({ slug: "first-post", title: "首篇", series: "设计思考", seriesOrder: 1, publication: { currentPublicHash: "hash-0", publishedHash: "hash-0", verifiedAt: null, indexedHash: "hash-0", latestAttemptStage: null }, updatedAt: "2026-11-20T10:00:00.000Z" }),
    ],
    total: 2, generatedAt: "2026-11-23T10:00:00.000Z", gitAvailable: true, publicationAvailable: true,
  }));
  useContentDetailMock.mockReturnValue(mockQuery({ data: { id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", raw: BASE_RAW, hash: "hash-1", updatedAt: "2026-11-23T10:00:00.000Z" } }));
  useSaveContentMock.mockReturnValue(mockMutation(async ({ raw }: { raw: string }) => ({ slug: "demo-post", raw, hash: "hash-2" })));
  useDeleteContentMock.mockReturnValue(mockMutation(async () => ({ ok: true, slug: "demo-post", scope: "local-draft", message: "已删除本地草稿" })));
  useMutateSeriesMock.mockReturnValue(mockMutation(async () => ({ ok: true, action: "reorder", series: "设计思考", affectedSlugs: [], publishedRemote: false, message: "ok" })));
  exportAdminContentMock.mockResolvedValue({ slug: "demo-post", ext: ".md", sha256: "hash-1", raw: BASE_RAW, updatedAt: "2026-11-23T10:00:00.000Z" });
  usePrepareContentReleaseMock.mockReturnValue(mockMutation(async () => ({ id: "rel-1", stage: "PREPARED" })));
  useTriggerContentReleaseMock.mockReturnValue(mockMutation(async () => ({ ok: true })));
  useVerifyContentReleaseMock.mockReturnValue(mockMutation());
  useReconcileContentReleaseMock.mockReturnValue(mockMutation());
  useCancelContentReleaseMock.mockReturnValue(mockMutation());
  useDeleteContentVersionTagMock.mockReturnValue(mockMutation(async () => ({ ok: true, slug: "demo-post", versions: [] })));
  useRecordSocialShareMock.mockReturnValue(mockMutation(async () => ({ ok: true })));
  useLatestContentReleaseMock.mockReturnValue({ data: null, refetch: vi.fn() });
  useContentVersionMock.mockReturnValue({ data: { workingHash: "hash-1", publishedHash: null, indexedHash: null }, refetch: vi.fn() });
  useContentVersionHistoryMock.mockReturnValue(mockQuery({ slug: "demo-post", versions: [] }));
  useGraphHealthMock.mockReturnValue(mockQuery({ issues: [], hubs: [], totals: { notes: 2, linkEdges: 1, isolatedNotes: 0 } }));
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
  usePublishToGoodloopMock.mockReturnValue(mockMutation());
  useReconcileGoodloopPageMock.mockReturnValue(mockMutation());
  previewGoodloopPublishMock.mockReset();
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

describe("ContentDetailPage（极简画布 + 统一更新弹窗 + 系列生命周期）", () => {
  it("无次级标签与常驻摘要框；空白新草稿自动聚焦标题；··· 菜单严格仅 4 项", async () => {
    useContentDetailMock.mockReturnValueOnce({
      isPending: false,
      isError: false,
      data: {
        data: { id: "new-draft", slug: "new-draft", title: "", type: "knowledge", raw: "---\ntitle: \"\"\nvisibility: draft\n---\n\n", hash: "h0", updatedAt: "2026-11-23T10:00:00.000Z" },
      },
      refetch: vi.fn(),
    });

    const { container } = renderDetail("new-draft");
    const titleInput = screen.getByLabelText("文章标题") as HTMLInputElement;
    expect(document.activeElement).toBe(titleInput);
    expect(screen.queryByLabelText("文章摘要")).toBeNull();
    expect(screen.queryByText("选项")).toBeNull();
    expect(container.querySelectorAll(".editor-menu-pop .editor-menu-item").length).toBe(4);

    fireEvent.change(titleInput, { target: { value: "新标题" } });
    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "# 正文\n\n新段落 #效率" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeTruthy());
  });

  it("未发布草稿点击「发布」立即串行 save → prepare → release", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    await waitFor(() => expect(order).toEqual(["save", "prepare:inplace", "release:rel-99"]));
    expect(savedPayload).toContain("visibility: public");
    expect(savedPayload).toContain("这是自动提炼的首段，谈论 #极简 与 #AI");
    expect(getAdminUiEvents().map((e) => e.event)).toContain("publish.flow_completed");
  });

  it("已上线文章点「更新」开内联气泡：留空静默更新不改 updated，填说明封存版本并改 updated", async () => {
    const pubRaw = "---\ntitle: 测试文章\nupdated: 2026-11-01\nsummary: 已有摘要\nvisibility: public\n---\n\n正文\n";
    useContentDetailMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: { data: { id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", raw: pubRaw, hash: "hash-1", updatedAt: "2026-11-23T10:00:00.000Z" } },
      refetch: vi.fn(),
    });
    const savedPayloads: string[] = [];
    useSaveContentMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async ({ raw }: { raw: string }) => { savedPayloads.push(raw); return { slug: "demo-post", raw, hash: "hash-2" }; }),
    });
    const prepareMutate = vi.fn(async () => ({ id: "rel-tag", stage: "PREPARED" }));
    usePrepareContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: prepareMutate });
    useContentVersionMock.mockReturnValue({ data: { workingHash: "hash-1", currentPublicHash: "hash-pub", publishedHash: "hash-pub", indexedHash: "hash-pub" }, refetch: vi.fn() });
    useContentVersionHistoryMock.mockReturnValue({
      isPending: false, isError: false,
      data: { slug: "demo-post", versions: [{ version: 1, contentHash: "c1", note: "首版", publishedAt: "2026-11-23T00:00:00Z", releaseId: "r1" }] },
      refetch: vi.fn(),
    });

    renderDetail();
    // 分享按钮仅在 isLive 时可见
    expect(screen.getByRole("button", { name: "分享" })).toBeTruthy();

    // 留空确定：静默修字，不改 updated、不传 versionNote
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    const noteInput = screen.getByPlaceholderText(/修订说明（留空静默修字/);
    expect(document.activeElement).toBe(noteInput);
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(prepareMutate).toHaveBeenCalledWith(expect.not.objectContaining({ createVersionTag: true })));
    expect(savedPayloads).toHaveLength(0);

    // 填写说明：封存版本并推 updated
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    fireEvent.change(screen.getByPlaceholderText(/修订说明（留空静默修字/), { target: { value: "补充实战案例" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(prepareMutate).toHaveBeenCalledWith(expect.objectContaining({ versionNote: "补充实战案例", createVersionTag: true })));
    expect(savedPayloads[0]).not.toContain("updated: 2026-11-01");

    // 设为私密后再点更新被拦截，必须先点「转为公开」
    fireEvent.click(screen.getByRole("button", { name: "设为私密" }));
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect(await screen.findByText(/当前为私密文章/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "转为公开" }));

    // 左侧 v1 徽章打开历史抽屉并可删标签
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
    fireEvent.click(screen.getByRole("button", { name: "v1" }));
    fireEvent.click(screen.getAllByRole("button", { name: "删标签" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "确认删 v2" }));
    await waitFor(() => expect(delTagMutate).toHaveBeenCalledWith(2));
  });

  it("SeriesPopover 支持按确认提交、成员排序、续篇、改名、导出与二次确认解散", async () => {
    const savedPayloads: Array<{ slug: string; raw: string }> = [];
    useSaveContentMock.mockReturnValue({
      isPending: false,
      mutateAsync: vi.fn(async ({ slug, raw }: { slug: string; raw: string }) => { savedPayloads.push({ slug, raw }); return { slug, raw, hash: "hash-2" }; }),
    });
    const seriesMutate = vi.fn(async () => ({ ok: true, action: "reorder", series: "设计思考", affectedSlugs: [], publishedRemote: false, message: "ok" }));
    useMutateSeriesMock.mockReturnValue({ isPending: false, mutateAsync: seriesMutate });

    renderDetail();
    // 切换栏目
    fireEvent.change(screen.getByLabelText("公开栏目"), { target: { value: "make-idea" } });

    // 打开 SeriesPopover：逐字输入不触发保存
    fireEvent.click(screen.getByRole("button", { name: "+ 系列" }));
    const seriesInput = screen.getByLabelText("系列名称");
    fireEvent.change(seriesInput, { target: { value: "设计" } });
    expect(screen.queryByRole("button", { name: "续篇" })).toBeNull();

    // 回车提交系列名，触发计算 seriesOrder: 2 并显现成员列表与操作
    fireEvent.change(seriesInput, { target: { value: "设计思考" } });
    fireEvent.keyDown(seriesInput, { key: "Enter" });
    expect(screen.getByRole("button", { name: "设计思考 · #2/2" })).toBeTruthy();

    // 排序上移
    fireEvent.click(screen.getByRole("button", { name: "上移 测试文章" }));
    await waitFor(() => expect(seriesMutate).toHaveBeenCalledWith({ action: "reorder", series: "设计思考", orderedSlugs: ["demo-post", "first-post"] }));

    // 改名
    fireEvent.click(screen.getByRole("button", { name: "改名" }));
    fireEvent.change(screen.getByLabelText("新系列名称"), { target: { value: "极简设计" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(seriesMutate).toHaveBeenCalledWith({ action: "rename", from: "设计思考", to: "极简设计" }));

    // 导出 .md 与 导出包
    exportAdminContentMock.mockResolvedValueOnce({
      format: "walker-series-markdown/v1", series: "极简设计", count: 2, exportedAt: "2026-11-24T00:00:00.000Z", sha256: "s", filename: "极简设计.md", markdown: "# 极简设计\n", slugs: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "导出 .md" }));
    await waitFor(() => expect(exportAdminContentMock).toHaveBeenCalledWith({ series: "极简设计", format: "markdown" }));
    expect(downloadTextFileMock).toHaveBeenCalledWith("极简设计.md", "# 极简设计\n", "text/markdown;charset=utf-8");

    // 零弹窗创建续篇
    fireEvent.click(screen.getByRole("button", { name: "续篇" }));
    await waitFor(() =>
      expect(savedPayloads.some((p) => p.slug === "demo-post-2" && p.raw.includes("[[demo-post|测试文章]]") && p.raw.includes("type: idea"))).toBe(true),
    );
    expect(navigateMock).toHaveBeenCalledWith("/content/demo-post-2");

    // 二次确认解散
    fireEvent.click(screen.getByRole("button", { name: /^极简设计 · #1\// }));
    fireEvent.click(screen.getByRole("button", { name: "解散" }));
    expect(seriesMutate).not.toHaveBeenCalledWith({ action: "dissolve", series: "极简设计" });
    fireEvent.click(screen.getByRole("button", { name: "确认解散" }));
    await waitFor(() => expect(seriesMutate).toHaveBeenCalledWith({ action: "dissolve", series: "极简设计" }));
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

  it("超时旧 VERIFYING 绝不锁死按钮；正文 [[ 补全与页尾「脉络」正常联动", async () => {
    const verifyMutate = vi.fn(async () => ({ verified: false, reason: "online-hash-not-confirmed" }));
    useVerifyContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: verifyMutate });
    useLatestContentReleaseMock.mockReturnValue({ data: { id: "rel-old", stage: "VERIFYING", updatedAt: "2026-11-20T00:00:00.000Z" }, refetch: vi.fn() });

    renderDetail();
    expect(screen.getByText("上次发布超时未确证")).toBeTruthy();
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

  it("支持 header「还原」与菜单「导出 Markdown」", async () => {
    const deleteMutate = vi.fn(async () => ({ ok: true, slug: "demo-post", scope: "discard-draft", message: "已放弃未上线修改，恢复为线上版本" }));
    useDeleteContentMock.mockReturnValue({ isPending: false, mutateAsync: deleteMutate });
    useContentVersionMock.mockReturnValue({ data: { workingHash: "local-saved", currentPublicHash: "pub-new", publishedHash: "pub-old", indexedHash: "pub-old" }, refetch: vi.fn() });
    fetchContentDetailMock.mockResolvedValue({ id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", raw: "---\ntitle: 测试文章\nsummary: 原\nvisibility: public\n---\n\n# 线上原版\n", hash: "hash-restored", updatedAt: "2026-11-24T00:00:00.000Z" });

    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "导出 Markdown" }));
    await waitFor(() => expect(exportAdminContentMock).toHaveBeenCalledWith("demo-post"));
    expect(downloadTextFileMock).toHaveBeenCalledWith("demo-post.md", BASE_RAW, "text/markdown;charset=utf-8");

    fireEvent.click(screen.getByRole("button", { name: "还原" }));
    expect(deleteMutate).not.toHaveBeenCalled();
    expect(screen.getByText("确认放弃本地未发改动？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认还原" }));
    await waitFor(() => expect(deleteMutate).toHaveBeenCalledWith({ slug: "demo-post", mode: "discard-draft" }));
    await waitFor(() => expect((screen.getByLabelText("文章正文") as HTMLTextAreaElement).value).toContain("线上原版"));
  });

  it("新鲜 VERIFYING 锁定发布与 ⌘⇧P，45 秒后才展示「立即核对」；复用在途单跳过 trigger", async () => {
    const recent10s = new Date(Date.now() - 10_000).toISOString();
    useLatestContentReleaseMock.mockReturnValue({ data: { id: "rel-fresh", stage: "VERIFYING", updatedAt: recent10s }, refetch: vi.fn() });
    const prepareMutate = vi.fn(async () => ({ id: "rel-fresh", stage: "VERIFYING" }));
    const triggerMutate = vi.fn(async () => ({ ok: true }));
    usePrepareContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: prepareMutate });
    useTriggerContentReleaseMock.mockReturnValue({ isPending: false, mutateAsync: triggerMutate });

    const { rerender } = renderDetail();
    const pubBtn = screen.getByRole("button", { name: "上线核验中…" }) as HTMLButtonElement;
    expect(pubBtn.disabled).toBe(true);
    expect(screen.getByText(/等待线上生效（\d+s）/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "立即核对" })).toBeNull();

    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true });
    expect(prepareMutate).not.toHaveBeenCalled();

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

    fireEvent.change(screen.getByLabelText("文章正文"), { target: { value: "新内容" } });
    const unlockedBtn = screen.getByRole("button", { name: "发布" }) as HTMLButtonElement;
    expect(unlockedBtn.disabled).toBe(false);
    fireEvent.click(unlockedBtn);
    await waitFor(() => expect(prepareMutate).toHaveBeenCalledTimes(1));
    expect(triggerMutate).not.toHaveBeenCalled();
  });

  it("Goodloop 独立发布流：草稿/私密文章也可发到 Goodloop；已在 Goodloop 的文章点「更新」顺带更新且支持未生效重试", async () => {
    window.localStorage.setItem(
      "walker_connected_rivers_v1",
      JSON.stringify([
        {
          id: "goodloop",
          name: "Goodloop",
          origin: "https://goodloop.si",
          studioOrigin: "https://studio.goodloop.si",
          embedUrl: "https://studio.goodloop.si/embed",
          mode: "legacy",
        },
      ]),
    );
    const sampleTree = {
      id: "goodloop",
      parentId: null,
      children: [
        { id: "home", title: "DIYBOT 工作手册", kind: "home" as const, route: "/" },
        {
          id: "prompt-handbook",
          title: "Prompt 手册",
          kind: "section" as const,
          children: [
            {
              id: "beginner",
              title: "入门",
              kind: "group" as const,
              pages: [{ doc: "first-task", title: "对照三份资料，做一个决定" }],
            },
          ],
        },
      ],
    };

    const sampleContainers = [
      {
        id: "beginner",
        title: "入门",
        pathTitles: ["Prompt 手册", "入门"],
        kind: "group" as const,
        pages: [{ doc: "first-task" }],
      },
    ];
    const samplePages = [
      {
        doc: "first-task",
        title: "对照三份资料，做一个决定",
        groupId: "beginner",
        groupTitle: "入门",
        groupPath: ["Prompt 手册", "入门"],
        index: 0,
        sourceKind: "native" as const,
        sourceSlug: null,
        url: "https://goodloop.si/start/first-task",
        hasMdxComponents: true,
      },
    ];

    // 1. 草稿/私密文章同样显示「同时发到 Goodloop」入口（iwalk 与 Goodloop 两个独立开关）
    useGoodloopTreeMock.mockReturnValue(
      mockQuery({
        enabled: true,
        goodloopOrigin: "https://goodloop.si",
        tree: sampleTree,
        containers: sampleContainers,
        pageTitles: { "first-task": "对照三份资料，做一个决定" },
        pages: samplePages,
        locationsBySlug: {},
        recordsByDoc: {},
        recordsBySlug: {},
      }),
    );
    previewGoodloopPublishMock.mockResolvedValue({
      slug: "demo-post",
      title: "测试文章",
      doc: "demo-post",
      url: "https://goodloop.si/start/demo-post",
      mode: "insert",
      targetGroupId: "beginner",
      targetGroupTitle: "入门",
      markdown: "---\ntitle: 测试文章\n---\n\n正文\n",
      existingMarkdown: null,
      diff: { addedCount: 5, removedCount: 0, unchangedCount: 0, hasChanges: true, lines: [] },
      referencedAnchors: [],
      unresolvedWikiLinks: [],
      resolvedWikiLinks: [],
      replacedHasComponents: false,
      existingLocation: null,
      warnings: [],
    });
    const publishGoodloopMutate = vi.fn(async () => ({
      record: {
        doc: "demo-post",
        slug: "demo-post",
        action: "publish" as const,
        state: "VERIFYING" as const,
        idempotencyKey: "k1",
        commit: "c1",
        expectedTitle: "测试文章",
        expectedSnippet: null,
        url: "https://goodloop.si/start/demo-post",
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: "2026-12-08T19:00:00Z",
      },
      tree: sampleTree,
    }));
    usePublishToGoodloopMock.mockReturnValue({ isPending: false, mutateAsync: publishGoodloopMutate });

    const draftRender = renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "同时发到 Goodloop" }));
    expect(await screen.findByText("https://goodloop.si/start/demo-post")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("选择位置"), { target: { value: "first" } });
    await waitFor(() =>
      expect(previewGoodloopPublishMock).toHaveBeenLastCalledWith(
        { slug: "demo-post", target: { mode: "insert", groupId: "beginner", position: "first" } },
        expect.any(Object),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认发到 Goodloop" }));
    await waitFor(() =>
      expect(publishGoodloopMutate).toHaveBeenCalledWith({
        slug: "demo-post",
        target: { mode: "insert", groupId: "beginner", position: "first" },
        confirm: true,
      }),
    );
    expect(await screen.findByText(/等待 goodloop\.si 线上生效/)).toBeTruthy();
    draftRender.unmount();

    // 2. 已在 Goodloop 的文章点「更新」弹出顺带更新勾选，提交后联动更新 Goodloop；未生效态支持一键重试核对
    const pubRaw = "---\ntitle: 测试文章\nupdated: 2026-12-08\nsummary: 已有摘要\nvisibility: public\n---\n\n正文\n";
    useContentDetailMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: { data: { id: "demo-post", slug: "demo-post", title: "测试文章", type: "knowledge", raw: pubRaw, hash: "hash-1", updatedAt: "2026-12-08T10:00:00.000Z" } },
      refetch: vi.fn(),
    });
    useContentVersionMock.mockReturnValue({
      data: { workingHash: "hash-1", currentPublicHash: "hash-pub", publishedHash: "hash-pub", indexedHash: "hash-pub" },
      refetch: vi.fn(),
    });
    publishGoodloopMutate.mockClear();
    const reconcileMutate = vi.fn(async () => ({
      record: {
        doc: "first-task",
        slug: "demo-post",
        action: "publish" as const,
        state: "LIVE" as const,
        idempotencyKey: "k1",
        commit: "c1",
        expectedTitle: "测试文章",
        expectedSnippet: null,
        url: "https://goodloop.si/start/first-task",
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: "2026-12-08T19:01:00Z",
      },
      tree: sampleTree,
    }));
    useReconcileGoodloopPageMock.mockReturnValue({ isPending: false, mutateAsync: reconcileMutate });
    useGoodloopTreeMock.mockReturnValue(
      mockQuery({
        enabled: true,
        goodloopOrigin: "https://goodloop.si",
        tree: sampleTree,
        containers: sampleContainers,
        pageTitles: { "first-task": "对照三份资料，做一个决定" },
        pages: samplePages,
        locationsBySlug: {
          "demo-post": {
            slug: "demo-post",
            doc: "first-task",
            title: "对照三份资料，做一个决定",
            groupId: "beginner",
            groupTitle: "入门",
            groupPath: ["Prompt 手册", "入门"],
            index: 0,
            url: "https://goodloop.si/start/first-task",
          },
        },
        recordsByDoc: {
          "first-task": {
            doc: "first-task",
            slug: "demo-post",
            action: "publish",
            state: "VERIFY_TIMEOUT",
            idempotencyKey: "k1",
            commit: "c1",
            expectedTitle: "测试文章",
            expectedSnippet: null,
            url: "https://goodloop.si/start/first-task",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: "2026-12-08T19:00:00Z",
          },
        },
        recordsBySlug: {},
      }),
    );

    renderDetail();
    expect(screen.getByText(/Goodloop · 入门/)).toBeTruthy();
    expect(screen.getByText("Goodloop 未生效，可重试")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试核对" }));
    await waitFor(() => expect(reconcileMutate).toHaveBeenCalledWith("first-task"));
    expect(await screen.findByText("Goodloop 已上线")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect(screen.getByText(/顺带更新 Goodloop 上这一页（入门）/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(publishGoodloopMutate).toHaveBeenCalledWith({
        slug: "demo-post",
        target: { mode: "replace", doc: "first-task" },
        confirm: true,
      }),
    );
  });
});
