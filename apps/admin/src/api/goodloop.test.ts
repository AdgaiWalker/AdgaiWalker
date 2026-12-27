import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGoodloopDocUrl,
  listGoodloopContainers,
  parseGoodloopSource,
  type GoodloopMutationResponse,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopTree,
  type GoodloopTreeResponse,
} from "@walker/shared/goodloop";
import {
  fetchGoodloopSlugStatus,
  fetchGoodloopStatus,
  fetchGoodloopTree,
  GOODLOOP_API_ROUTES,
  isGoodloopRecordInFlight,
  moveGoodloopPage,
  previewGoodloopPublish,
  publishToGoodloop,
  reconcileGoodloopPage,
  removeGoodloopPage,
} from "./goodloop";
import { clearPrivateSession } from "./session";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-request-id": "req-gl-3" },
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
        { id: "guide", title: "手册说明", kind: "group", pages: [{ doc: "handbook" }] },
        {
          id: "beginner",
          title: "入门",
          kind: "group",
          pages: [{ doc: "first-task" }, { doc: "bot", source: "iwalk:bot" }],
        },
      ],
    },
    { id: "tools", title: "工具", kind: "section", pages: [{ doc: "tools" }] },
    { id: "github", title: "GitHub", kind: "external", href: "https://github.com/AdgaiWalker/deepseek-bot-guide" },
  ],
};

function makeRecord(overrides: Partial<GoodloopPublishRecord> = {}): GoodloopPublishRecord {
  return {
    doc: "bot",
    slug: "bot",
    action: "publish",
    state: "VERIFYING",
    idempotencyKey: "k1",
    commit: "abc123",
    expectedTitle: "个人 Bot",
    expectedSnippet: null,
    url: "https://goodloop.si/start/bot",
    lastErrorCode: null,
    lastErrorMessage: null,
    updatedAt: "2026-12-08T19:00:00Z",
    ...overrides,
  };
}

afterEach(() => {
  clearPrivateSession();
  vi.unstubAllGlobals();
});

describe("goodloop API 客户端（@walker/shared SSOT）", () => {
  it("对接全部 /admin/goodloop 端点并返回与 @walker/shared 一致的契约结构", async () => {
    const treeRes: GoodloopTreeResponse = {
      enabled: true,
      goodloopOrigin: "https://goodloop.si",
      tree: SAMPLE_TREE,
      containers: listGoodloopContainers(SAMPLE_TREE),
      pageTitles: { handbook: "手册说明", "first-task": "对照三份资料", bot: "个人 Bot", tools: "工具" },
      pages: [],
      locationsBySlug: {},
      recordsByDoc: {},
      recordsBySlug: {},
    };
    const previewRes: GoodloopPublishPreviewResponse = {
      slug: "bot",
      title: "个人 Bot",
      doc: "bot",
      url: "https://goodloop.si/start/bot",
      mode: "insert",
      targetGroupId: "beginner",
      targetGroupTitle: "入门",
      markdown: "---\ntitle: 个人 Bot\n---\n\n正文\n",
      existingMarkdown: null,
      diff: { addedCount: 1, removedCount: 0, unchangedCount: 0, hasChanges: true, lines: [] },
      referencedAnchors: [],
      unresolvedWikiLinks: [],
      resolvedWikiLinks: [],
      replacedHasComponents: false,
      existingLocation: null,
      warnings: [],
    };
    const mutationRes: GoodloopMutationResponse = {
      record: makeRecord(),
      tree: SAMPLE_TREE,
    };

    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(treeRes))
      .mockResolvedValueOnce(json({ enabled: true, goodloopOrigin: "https://goodloop.si", recordsByDoc: {}, recordsBySlug: {}, locationsBySlug: {} }))
      .mockResolvedValueOnce(json({ enabled: true, goodloopOrigin: "https://goodloop.si", slug: "bot", location: null, record: null }))
      .mockResolvedValueOnce(json(previewRes))
      .mockResolvedValueOnce(json(mutationRes))
      .mockResolvedValueOnce(json(mutationRes))
      .mockResolvedValueOnce(json(mutationRes))
      .mockResolvedValueOnce(json(mutationRes));
    vi.stubGlobal("fetch", fetcher);

    expect(await fetchGoodloopTree()).toEqual(treeRes);
    await fetchGoodloopStatus();
    await fetchGoodloopSlugStatus("bot");
    expect(await previewGoodloopPublish({ slug: "bot", target: { mode: "insert", groupId: "beginner", position: "first" } })).toEqual(previewRes);
    expect(await publishToGoodloop({ slug: "bot", target: { mode: "insert", groupId: "beginner", position: "first" }, confirm: true })).toEqual(mutationRes);
    expect(await moveGoodloopPage({ doc: "bot", targetGroupId: "tools", position: "last", confirm: true })).toEqual(mutationRes);
    expect(await removeGoodloopPage({ doc: "bot", confirm: true })).toEqual(mutationRes);
    expect(await reconcileGoodloopPage("bot")).toEqual(mutationRes);

    expect(fetcher.mock.calls.map(([url, init]) => [url, (init as RequestInit).method])).toEqual([
      [`/api${GOODLOOP_API_ROUTES.tree}`, "GET"],
      [`/api${GOODLOOP_API_ROUTES.status}`, "GET"],
      [`/api${GOODLOOP_API_ROUTES.statusBySlug("bot")}`, "GET"],
      [`/api${GOODLOOP_API_ROUTES.publishPreview}`, "POST"],
      [`/api${GOODLOOP_API_ROUTES.publish}`, "POST"],
      [`/api${GOODLOOP_API_ROUTES.move}`, "POST"],
      [`/api${GOODLOOP_API_ROUTES.remove}`, "POST"],
      [`/api${GOODLOOP_API_ROUTES.reconcile("bot")}`, "POST"],
    ]);
  });

  it("L3 写操作缺 confirm: true 时本地 fail-closed 且不发请求", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    expect(() =>
      publishToGoodloop({
        slug: "bot",
        target: { mode: "insert", groupId: "beginner", position: "first" },
        confirm: false as unknown as true,
      }),
    ).toThrow(/显式确认/);
    expect(() =>
      moveGoodloopPage({ doc: "bot", targetGroupId: "tools", position: "last", confirm: undefined as unknown as true }),
    ).toThrow(/显式确认/);
    expect(() => removeGoodloopPage({ doc: "bot", confirm: false as unknown as true })).toThrow(/显式确认/);
    expect(fetcher).not.toHaveBeenCalled();

    expect(isGoodloopRecordInFlight(makeRecord({ state: "COMMITTING" }))).toBe(true);
    expect(isGoodloopRecordInFlight(makeRecord({ state: "VERIFYING" }))).toBe(true);
    expect(isGoodloopRecordInFlight(makeRecord({ state: "LIVE" }))).toBe(false);
    expect(parseGoodloopSource("iwalk:bot")).toEqual({ kind: "iwalk", slug: "bot" });
    expect(buildGoodloopDocUrl("https://goodloop.si", "first-task")).toBe("https://goodloop.si/start/first-task");
  });
});
