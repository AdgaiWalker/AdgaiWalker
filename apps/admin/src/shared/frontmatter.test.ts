import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractSummaryFromRaw } from "@walker/shared/content";
import { parseDocFrontmatter, updateDocFrontmatter } from "./frontmatter-core";
import {
  applySystemMetadata,
  autoSlug,
  buildContinuationDraft,
  computeNextSeriesOrder,
  derivePlainSummary,
  extractInlineTags,
  promoteDraftForPublish,
  togglePrivacyMode,
} from "./frontmatter-workflows";

const SAMPLE = [
  "---", 'title: "旧标题"', "date: 2026-11-23", "updated: 2026-11-23", "type: knowledge",
  "form: note", "domain: thinking", "intent: clarify", "valueMode: insight", 'summary: "旧摘要"',
  "tags:", "  - 设计", "  - 极简", "visibility: draft", "aiUsePolicy:", "  level: AI-2",
  "  readable: true", "---", "", "# 正文第一段", "", "内容",
].join("\n");

const MULTILINE_SAMPLE = [
  "---", "title: 龙虾的核心价值", "summary: >-", "  第一行摘要内容，", "  第二行继续展开。",
  "related:", "  - foo", "visibility: public", "---", "", "正文段落",
].join("\n");

describe("frontmatter 剥离与无损回写", () => {
  it("正确拆分与保留未知 YAML 块、块标量 summary: >- 与尾部空白", () => {
    const doc = parseDocFrontmatter(SAMPLE);
    expect([doc.hasFrontmatter, doc.title, doc.summary, doc.tags, doc.visibility, doc.body]).toEqual([
      true, "旧标题", "旧摘要", ["设计", "极简"], "draft", "# 正文第一段\n\n内容",
    ]);

    const next = updateDocFrontmatter(SAMPLE, { title: 'AI "极简" 时代 ', summary: "一句话 ", body: "新正文" });
    expect(next).toContain("form: note");
    expect(next).toContain("  level: AI-2");
    expect(parseDocFrontmatter(next).title).toBe('AI "极简" 时代 ');
    const promoted = promoteDraftForPublish(next, "demo-slug", "2026-11-24");
    expect(parseDocFrontmatter(promoted.raw).title).toBe('AI "极简" 时代');
    expect(parseDocFrontmatter(promoted.raw).summary).toBe("一句话");

    expect(parseDocFrontmatter(MULTILINE_SAMPLE).summary).toBe("第一行摘要内容， 第二行继续展开。");
    expect(extractSummaryFromRaw(MULTILINE_SAMPLE)).toBe("第一行摘要内容， 第二行继续展开。");
    const updated = updateDocFrontmatter(MULTILINE_SAMPLE, { summary: "更新后的一句话摘要" });
    expect(updated).toContain("related:\n  - foo");
    expect(updated).not.toContain("第一行摘要内容");
    expect(parseDocFrontmatter(updated).summary).toBe("更新后的一句话摘要");
  });

  it("真实全仓回归：content/log/*.md 全部文章均可无损解析且改写摘要不破坏 YAML", () => {
    const dir = path.resolve(process.cwd(), "../../content/log");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const raw = fs.readFileSync(path.join(dir, file), "utf8");
      const parsed = parseDocFrontmatter(raw);
      expect(parsed.hasFrontmatter, file).toBe(true);
      expect([parsed.summary, extractSummaryFromRaw(raw)], file).not.toContain(">-");
      const reparsed = parseDocFrontmatter(updateDocFrontmatter(raw, { title: parsed.title, summary: parsed.summary, tags: parsed.tags }));
      expect([reparsed.title, reparsed.summary, reparsed.tags], file).toEqual([parsed.title, parsed.summary, parsed.tags]);
    }
  });

  it.each([
    { name: "草稿转正", raw: SAMPLE, opts: undefined, changed: true, vis: "public", updated: "2026-11-24" },
    { name: "旧 published: false 清理", raw: "---\ntitle: 旧文\nsummary: 已有摘要\nvisibility: public\npublished: false\n---\n\n正文", opts: undefined, changed: true, vis: "public", updated: "2026-11-24" },
    { name: "private 不动", raw: "---\ntitle: 私密 \nsummary: \nvisibility: private\n---\n\n私密正文", opts: undefined, changed: false, vis: "private", updated: undefined },
    { name: "已公开静默保留原 updated", raw: "---\ntitle: 已公开\nupdated: 2026-11-01\nsummary: 已有摘要\nvisibility: public\n---\n\n正文", opts: undefined, changed: false, vis: "public", updated: "2026-11-01" },
    { name: "bumpUpdated 更新日期", raw: "---\ntitle: 已公开\nupdated: 2026-11-01\nsummary: 已有摘要\nvisibility: public\n---\n\n正文", opts: { bumpUpdated: true }, changed: true, vis: "public", updated: "2026-11-24" },
  ])("发布转正: $name", ({ raw, opts, changed, vis, updated }) => {
    const res = promoteDraftForPublish(raw, "slug", "2026-11-24", undefined, opts);
    expect(res.changed).toBe(changed);
    expect(parseDocFrontmatter(res.raw).visibility).toBe(vis);
    expect(res.raw).not.toContain("published:");
    if (updated) expect(res.raw).toContain(`updated: ${updated}`);
  });

  it("series/hall 清空、line separator 清洗与 autoSlug/continuation", () => {
    const legacy = "---\ntitle: 旧文\nsummary: 摘要\n---\n\n第一行\u2028第二行\u2029第三行";
    expect(parseDocFrontmatter(legacy).body).toContain("\u2028");
    const updated = updateDocFrontmatter(SAMPLE, { series: "设计思考", seriesOrder: 3, hall: "condition", body: "行一\u2028行二\u2029行三" });
    expect(parseDocFrontmatter(updated)).toMatchObject({ series: "设计思考", seriesOrder: 3, hall: "condition", body: "行一\n行二\n行三" });

    const cleared = updateDocFrontmatter(updated, { series: "", seriesOrder: null, hall: "" });
    expect(cleared).not.toContain("series:");
    expect(cleared).not.toContain("hall:");

    expect(autoSlug("Design Principles", new Set(["design-principles"]))).toBe("design-principles-2");
    expect(computeNextSeriesOrder([{ slug: "a", series: "设计思考", seriesOrder: 1 }, { slug: "b", series: "设计思考", seriesOrder: 2 }], "设计思考")).toBe(3);
    expect(computeNextSeriesOrder([{ slug: "a", series: "设计思考", seriesOrder: 1 }, { slug: "b", series: "设计思考", seriesOrder: 2 }], "设计思考", { slug: "b" }, true)).toBe(2);

    const draft = buildContinuationDraft({
      title: "设计原则 0–5", slug: "design-principles", sourceSlug: "design-for-people", sourceTitle: "设计为人与内容搭桥",
      type: "knowledge", hall: "lab", domain: "product", series: "设计思考", seriesOrder: 3, today: "2026-11-24",
    });
    expect(draft).toContain('series: "设计思考"');
    expect(draft).toContain("承接自 [[design-for-people|设计为人与内容搭桥]]。");
    expect(draft).not.toContain("related:");
  });

  it.each([
    { level: "AI-1" as const, readable: false, citable: false, actionable: false },
    { level: "AI-4" as const, readable: true, citable: true, actionable: true },
  ])("aiUsePolicy 更新 $level 时保留 reason", ({ level, readable, citable, actionable }) => {
    const base = "---\ntitle: 许可测试\naiUsePolicy:\n  level: AI-2\n  readable: true\n  reason: 公开教程可引用\n---\n\n正文";
    const next = updateDocFrontmatter(base, { aiLevel: level });
    expect(next).toContain(`  level: ${level}\n  readable: ${readable}\n  citable: ${citable}\n  actionable: ${actionable}\n  reason: 公开教程可引用`);
    expect(parseDocFrontmatter(next).aiLevel).toBe(level);
  });

  it("自动抽取 #标签 与摘要，私密 ↔ AI-1 单开关与故障回归", () => {
    const body = "# 标题\n\n这是探讨 [[419a2f|执行动作]] 的第一段，聊 #极简 与 #AI 。\n\n```ts\nconst x = '#notTag';\n```\n";
    expect(extractInlineTags(body)).toEqual(["极简", "AI"]);
    expect(derivePlainSummary(body, "标题", "demo")).toBe("这是探讨 执行动作 的第一段，聊 #极简 与 #AI 。");

    const synced = applySystemMetadata("---\ntitle: 测试\nsummary: 测试 · demo\nvisibility: draft\n---\n\n" + body, "demo");
    expect(parseDocFrontmatter(synced).tags).toEqual(["极简", "AI"]);
    const priv = togglePrivacyMode(synced);
    expect(parseDocFrontmatter(priv)).toMatchObject({ visibility: "private", aiLevel: "AI-1" });
    expect(parseDocFrontmatter(togglePrivacyMode(priv))).toMatchObject({ visibility: "draft", aiLevel: "AI-2" });

    const bot = "---\ntitle: \"个人 BOT 技术栈\"\nvisibility: draft\n---\n\n承接自 [[post-2026-12-01|原篇]]。\n# 1、底座\n主人账号：手机号、微信\n基建：云主机";
    expect(parseDocFrontmatter(applySystemMetadata(bot, "bot")).summary).toBe("主人账号：手机号、微信 基建：云主机");
    expect(extractInlineTags("#生产关系视角\n投入：聊 #AI 与（#极简）、#效率。")).toEqual(["AI", "极简", "效率"]);

    // 历史残留的 "· draft-..." 占位摘要在补写正文后自动自愈
    const stalePlaceholder = "---\ntitle: \"测试\"\nsummary: \"· draft-2026-12-14\"\nvisibility: public\n---\n\n这是补写后的第一段文字。";
    expect(parseDocFrontmatter(applySystemMetadata(stalePlaceholder, "draft-2026-12-14")).summary).toBe("这是补写后的第一段文字。");
    expect(derivePlainSummary("", "", "draft-2026-12-14")).toBe("draft-2026-12-14");
  });

  it("属性测试：applySystemMetadata 严格幂等且永不生成前导中点占位摘要", () => {
    const titles = ["", "   ", "测试", "关于 AI 的思考"] as const;
    const summaries = ["", "· demo-slug", "测试 · demo-slug", "已有手工摘要"] as const;
    const bodies = [
      "",
      "![clip](https://media.iwalk.pro/media/videos/a.mp4)",
      "第一段真实文字 #极简",
      "# 标题\n\n承接自 [[a|原篇]]。\n\n第二段正文内容 #效率",
    ] as const;

    for (const title of titles) {
      for (const summary of summaries) {
        for (const body of bodies) {
          const raw = `---\ntitle: ${JSON.stringify(title)}\nsummary: ${JSON.stringify(summary)}\nvisibility: public\n---\n\n${body}`;
          const once = applySystemMetadata(raw, "demo-slug");
          const twice = applySystemMetadata(once, "demo-slug");
          expect(twice).toBe(once);
          const parsed = parseDocFrontmatter(once);
          expect(parsed.summary.startsWith("· ")).toBe(false);
          if (body.includes("第一段") && summary !== "已有手工摘要") {
            expect(parsed.summary).toContain("第一段真实文字");
          }
        }
      }
    }
  });
});
