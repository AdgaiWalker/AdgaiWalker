import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminTranslationDetail } from "@walker/shared/i18n";
import { mockMutation, mockQuery } from "../../test/fixtures";
import { ContentTranslationEditor } from "./ContentTranslationEditor";

const {
  useContentTranslationMock,
  useSaveContentTranslationMock,
  usePublishContentTranslationMock,
  useDeleteContentTranslationMock,
} = vi.hoisted(() => ({
  useContentTranslationMock: vi.fn(),
  useSaveContentTranslationMock: vi.fn(),
  usePublishContentTranslationMock: vi.fn(),
  useDeleteContentTranslationMock: vi.fn(),
}));

vi.mock("../../api/queries", () => ({
  useContentTranslation: useContentTranslationMock,
  useSaveContentTranslation: useSaveContentTranslationMock,
  usePublishContentTranslation: usePublishContentTranslationMock,
  useDeleteContentTranslation: useDeleteContentTranslationMock,
  useMediaStorageConfig: () => mockQuery({ mode: "local" }),
}));

vi.mock("./LiveMarkdownEditor", () => ({
  LiveMarkdownEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea
      aria-label="译文正文"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function makeDetail(overrides: Partial<AdminTranslationDetail> = {}): AdminTranslationDetail {
  return {
    slug: "demo-post",
    locale: "en",
    exists: false,
    status: "missing",
    title: "",
    summary: "",
    sourceHash: "",
    updatedAt: "",
    raw: "",
    hash: null,
    body: "",
    sourceCurrentHash: HASH_A,
    sourceTitle: "示例文章",
    sourceSummary: "中文摘要",
    ...overrides,
  };
}

function renderEditor(props?: { onDirtyChange?: (dirty: boolean) => void }) {
  return render(
    <MemoryRouter>
      <ContentTranslationEditor
        slug="demo-post"
        locale="en"
        sourceTitle="示例文章"
        sourceSummary="中文摘要"
        sourceBody="中文正文"
        onBackToPrimary={vi.fn()}
        onDirtyChange={props?.onDirtyChange}
      />
    </MemoryRouter>,
  );
}

describe("ContentTranslationEditor（译文编辑、源码往返、乐观锁与 L3 确认）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSaveContentTranslationMock.mockReturnValue(mockMutation());
    usePublishContentTranslationMock.mockReturnValue(mockMutation());
    useDeleteContentTranslationMock.mockReturnValue(mockMutation());
  });

  it("未翻译静息态隐藏发布与删除按钮；填完保存时以 expectedHash: null 提交", async () => {
    useContentTranslationMock.mockReturnValue(mockQuery(makeDetail()));
    const savedDetail = makeDetail({
      exists: true,
      status: "synced",
      title: "Demo Essay",
      summary: "English summary",
      body: "English body.",
      sourceHash: HASH_A,
      hash: HASH_B,
      raw: "---\ntitle: \"Demo Essay\"\n---\n\nEnglish body.\n",
    });
    const saveMut = mockMutation(vi.fn().mockResolvedValue(savedDetail));
    useSaveContentTranslationMock.mockReturnValue(saveMut);

    renderEditor();

    expect(screen.getByText("未翻译")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "发布译文" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除译文" })).toBeNull();

    fireEvent.change(screen.getByLabelText("英文标题"), { target: { value: "Demo Essay" } });
    fireEvent.change(screen.getByLabelText("英文摘要"), { target: { value: "English summary" } });
    fireEvent.change(screen.getByLabelText("译文正文"), { target: { value: "English body." } });
    fireEvent.click(screen.getByRole("button", { name: "保存译文" }));

    await waitFor(() => expect(saveMut.mutateAsync).toHaveBeenCalledTimes(1));
    const call = (saveMut.mutateAsync as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.slug).toBe("demo-post");
    expect(call.locale).toBe("en");
    expect(call.expectedHash).toBeNull();
    expect(call.raw).toContain(`sourceHash: "${HASH_A}"`);
    expect(call.raw).toContain("English body.");
  });

  it("已有译文时发布与删除走 L3 Dialog：点取消发 0 请求，点确认才提交", async () => {
    const existing = makeDetail({
      exists: true,
      status: "stale",
      title: "Old Title",
      summary: "Old summary",
      body: "Old body",
      sourceHash: "0".repeat(64),
      hash: HASH_B,
      raw: "---\ntitle: \"Old Title\"\nsummary: \"Old summary\"\n---\n\nOld body\n",
    });
    useContentTranslationMock.mockReturnValue(mockQuery(existing));
    const publishMut = mockMutation(vi.fn().mockResolvedValue({ ok: true, slug: "demo-post", locale: "en", commit: "abc123" }));
    const deleteMut = mockMutation(vi.fn().mockResolvedValue({ ok: true, slug: "demo-post", locale: "en", scope: "local-draft" }));
    usePublishContentTranslationMock.mockReturnValue(publishMut);
    useDeleteContentTranslationMock.mockReturnValue(deleteMut);

    renderEditor();

    expect(screen.getByText(/中文原文在译文保存后有新修改/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "发布译文" }));
    expect(screen.getByRole("heading", { name: /确认发布 EN 译文/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(publishMut.mutateAsync).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "发布译文" }));
    fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
    await waitFor(() => expect(publishMut.mutateAsync).toHaveBeenCalledWith({ slug: "demo-post", locale: "en" }));

    fireEvent.click(screen.getByRole("button", { name: "删除译文" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(deleteMut.mutateAsync).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "删除译文" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(deleteMut.mutateAsync).toHaveBeenCalledWith({ slug: "demo-post", locale: "en" }));
  });

  it("源码模式改写切回画布不丢数据，源码模式删除后恢复干净态", async () => {
    const existing = makeDetail({
      exists: true,
      status: "synced",
      title: "Init Title",
      summary: "Init Summary",
      body: "Init Body",
      sourceHash: HASH_A,
      hash: HASH_B,
      raw: `---\ntitle: "Init Title"\nsummary: "Init Summary"\nsourceHash: "${HASH_A}"\n---\n\nInit Body\n`,
    });
    useContentTranslationMock.mockReturnValue(mockQuery(existing));
    const deleteMut = mockMutation(vi.fn().mockResolvedValue({ ok: true, slug: "demo-post", locale: "en", scope: "local-draft" }));
    useDeleteContentTranslationMock.mockReturnValue(deleteMut);
    const onDirtyChange = vi.fn();

    renderEditor({ onDirtyChange });

    // 切到源码修改再切回画布，内容必须保留
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    const rawArea = screen.getByLabelText("译文原始 Markdown 源码") as HTMLTextAreaElement;
    fireEvent.change(rawArea, {
      target: { value: `---\ntitle: "Edited In Raw"\nsummary: "Raw Sum"\nsourceHash: "${HASH_A}"\n---\n\nRaw Body\n` },
    });
    fireEvent.click(screen.getByRole("button", { name: "画布" }));
    expect((screen.getByLabelText("英文标题") as HTMLInputElement).value).toBe("Edited In Raw");
    expect((screen.getByLabelText("英文摘要") as HTMLInputElement).value).toBe("Raw Sum");
    expect((screen.getByLabelText("译文正文") as HTMLTextAreaElement).value).toContain("Raw Body");

    // 切回源码并删除译文，删除后 data-user-dirty 归零（非脏态）
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    fireEvent.click(screen.getByRole("button", { name: "删除译文" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(deleteMut.mutateAsync).toHaveBeenCalledTimes(1));
    const afterArea = screen.getByLabelText("译文原始 Markdown 源码");
    expect(afterArea.getAttribute("data-user-dirty")).toBe("false");
  });
});
