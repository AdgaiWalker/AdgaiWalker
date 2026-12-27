import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { imageBlock } from "@milkdown/crepe/feature/image-block";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { editorViewCtx } from "@milkdown/kit/core";
import { NodeSelection } from "@milkdown/kit/prose/state";
import { replaceAll } from "@milkdown/kit/utils";
import { validateWorkflowPackParts } from "@walker/shared/workflow";
import { describe, expect, it } from "vitest";
import {
  normalizeMilkdownMarkdown,
  protectInlineWorkspacePaths,
  unescapeTaskListMarker,
} from "./milkdown-markdown";
import { walkerMediaFeature } from "./milkdown-media-feature";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const REAL_WORKFLOW_SLUGS = [
  "evidence-matrix-from-sources",
  "decision-redteam-audit",
  "daily-noise-distiller",
  "periodic-source-watch",
] as const;

function parseYamlScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "[]") return [];
  if (/^-?\d+$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

/** 轻量确定性 YAML 子集解析器（覆盖 Bot Workflow Pack v0.1 全部嵌套对象与对象数组字段，零额外依赖）。 */
function parseWorkflowFrontmatterYaml(yamlText: string): Record<string, unknown> {
  const lines = yamlText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0 && !l.trim().startsWith("#"));

  function indentOf(line: string): number {
    return line.match(/^ */)?.[0].length ?? 0;
  }

  function parseBlock(startIdx: number, minIndent: number): { value: unknown; nextIdx: number } {
    if (startIdx >= lines.length) return { value: {}, nextIdx: startIdx };
    const first = lines[startIdx]!;
    if (first.slice(minIndent).startsWith("- ")) {
      const arr: unknown[] = [];
      let i = startIdx;
      while (i < lines.length && indentOf(lines[i]!) === minIndent && lines[i]!.slice(minIndent).startsWith("- ")) {
        const rest = lines[i]!.slice(minIndent + 2);
        const kvMatch = rest.match(/^([A-Za-z0-9_]+):(.*)$/);
        if (!kvMatch) {
          arr.push(parseYamlScalar(rest));
          i += 1;
          continue;
        }
        const item: Record<string, unknown> = {};
        const key = kvMatch[1]!;
        const valStr = kvMatch[2]!.trim();
        i += 1;
        if (valStr) {
          item[key] = parseYamlScalar(valStr);
        } else if (i < lines.length && indentOf(lines[i]!) > minIndent + 2) {
          const nested = parseBlock(i, indentOf(lines[i]!));
          item[key] = nested.value;
          i = nested.nextIdx;
        }
        while (i < lines.length && indentOf(lines[i]!) >= minIndent + 2) {
          const propIndent = indentOf(lines[i]!);
          const propLine = lines[i]!.slice(propIndent);
          const propMatch = propLine.match(/^([A-Za-z0-9_]+):(.*)$/);
          if (!propMatch) break;
          const pKey = propMatch[1]!;
          const pVal = propMatch[2]!.trim();
          i += 1;
          if (pVal) {
            item[pKey] = parseYamlScalar(pVal);
          } else if (i < lines.length && indentOf(lines[i]!) > propIndent) {
            const nested = parseBlock(i, indentOf(lines[i]!));
            item[pKey] = nested.value;
            i = nested.nextIdx;
          }
        }
        arr.push(item);
      }
      return { value: arr, nextIdx: i };
    }

    const obj: Record<string, unknown> = {};
    let i = startIdx;
    while (i < lines.length && indentOf(lines[i]!) === minIndent) {
      const content = lines[i]!.slice(minIndent);
      const match = content.match(/^([A-Za-z0-9_]+):(.*)$/);
      if (!match) break;
      const key = match[1]!;
      const valStr = match[2]!.trim();
      i += 1;
      if (valStr) {
        obj[key] = parseYamlScalar(valStr);
      } else if (i < lines.length && indentOf(lines[i]!) > minIndent) {
        const nested = parseBlock(i, indentOf(lines[i]!));
        obj[key] = nested.value;
        i = nested.nextIdx;
      }
    }
    return { value: obj, nextIdx: i };
  }

  return parseBlock(0, 0).value as Record<string, unknown>;
}

function splitFrontmatterAndBody(raw: string): { yaml: string; frontmatter: Record<string, unknown>; body: string } {
  const norm = raw.replace(/\r\n?/g, "\n");
  const match = norm.match(/^---\n([\s\S]*?)\n---\n+([\s\S]*)$/);
  if (!match) throw new Error("Missing workflow frontmatter");
  const yaml = match[1]!;
  return { yaml, frontmatter: parseWorkflowFrontmatterYaml(yaml), body: match[2]! };
}

describe("milkdown-markdown（Crepe 往返归一化、双链与 G6-3g 工作流保真护栏）", () => {
  it("还原 remark-stringify 对 [[wikilink]] 与 [[slug|别名]] 的反斜杠转义，同时保留代码块内原样", () => {
    const input = [
      "承接自 \\\\[\\\\[design-for-people|设计为人与内容搭桥\\\\]\\\\] 与 \\\\[\\\\[design-principles]]。",
      "",
      "行内示例 `\\\\[\\\\[keep-literal\\\\]\\\\]` 保持不动。",
      "",
      "```md",
      "\\\\[\\\\[in-fence\\\\]\\\\]",
      "```",
      "",
    ]
      .join("\n")
      .replace(/\\\\\[/g, "\\[")
      .replace(/\\\\\]/g, "\\]");

    const normalized = normalizeMilkdownMarkdown(input);
    expect(normalized).toContain("[[design-for-people|设计为人与内容搭桥]]");
    expect(normalized).toContain("[[design-principles]]");
    expect(normalized).toContain("`\\[\\[keep-literal\\]\\]`");
    expect(normalized).toContain("```md\n\\[\\[in-fence\\]\\]\n```");
  });

  it("真实 CrepeBuilder 往返保留单行 \\n、双行空段与 [[wikilink]] 语法", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const source = "第一行\n第二行\n\n承接自 [[design-for-people|设计原则]] 与 [[walker-launch]]。\n";

    const crepe = new CrepeBuilder({ root: host, defaultValue: source }).addFeature(placeholder, { text: "开始写作…" });
    await crepe.create();

    const exported = normalizeMilkdownMarkdown(crepe.getMarkdown());
    expect(exported).toContain("第一行\n第二行");
    expect(exported).toContain("[[design-for-people|设计原则]]");
    expect(exported).toContain("[[walker-launch]]");

    // 外部覆盖更新
    crepe.editor.action(replaceAll("新一行\n下一行\n\n参考 [[goout]]\n", true));
    const updated = normalizeMilkdownMarkdown(crepe.getMarkdown());
    expect(updated).toContain("新一行\n下一行");
    expect(updated).toContain("[[goout]]");

    await crepe.destroy();
    host.remove();
  });

  it("富媒体标准 Markdown 语法（#w=&h=&d=&poster=&scale=）经 CrepeBuilder + walkerMediaFeature 实时渲染可缩放图片、可播放视频与 B 站卡片", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const imgUrl = "https://media.iwalk.pro/media/images/0123456789abcdef01234567.webp#w=1200&h=800&scale=60";
    const videoUrl =
      "https://media.iwalk.pro/media/videos/abcdef0123456789abcdef01.mov#w=1920&h=1080&d=32&poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2Fposters%2F11223344556677889900aabb.webp&scale=75";
    const biliUrl =
      "https://www.bilibili.com/video/BV193JS62EPF/?trackid=web_pegasus_0&spm_id_from=333.1007.tianma.1-1-1.click";
    const source = `![构图说明](${imgUrl})\n\n![演示录像](${videoUrl})\n\n${biliUrl}\n`;

    const crepe = new CrepeBuilder({ root: host, defaultValue: source })
      .addFeature(imageBlock)
      .addFeature(walkerMediaFeature, {
        onUploadPoster: async () => "https://media.iwalk.pro/media/posters/newposter.webp",
      })
      .addFeature(placeholder, { text: "开始写作…" });
    await crepe.create();

    // 1) 图片块渲染左右拖拽手柄且按 scale=60% 等比显示
    const imgBlock = host.querySelector(".walker-media-block.is-image") as HTMLElement | null;
    expect(imgBlock).toBeTruthy();
    expect((imgBlock?.querySelector(".walker-media-frame") as HTMLElement | null)?.style.width).toBe("60%");
    expect(imgBlock?.querySelectorAll(".walker-media-handle").length).toBe(2);

    // 2) 本地/R2 视频块渲染真实可播放 <video controls> 且带「设为封面」按钮、左右拖拽手柄与 scale=75%
    const videoBlock = host.querySelector(".walker-media-block.is-video") as HTMLElement | null;
    expect(videoBlock).toBeTruthy();
    const videoEl = videoBlock?.querySelector("video") as HTMLVideoElement | null;
    expect(videoEl).toBeTruthy();
    expect(videoEl?.controls).toBe(true);
    expect(videoEl?.crossOrigin).toBe("anonymous");
    expect(videoEl?.getAttribute("src")).toBe("https://media.iwalk.pro/media/videos/abcdef0123456789abcdef01.mov");
    expect((videoBlock?.querySelector(".walker-media-frame") as HTMLElement | null)?.style.width).toBe("75%");
    expect(videoBlock?.querySelectorAll(".walker-media-handle").length).toBe(2);
    expect(videoBlock?.textContent).toContain("设为封面");

    // 3) 独立行 B 站链接（含跟踪参数）在编辑器内自动变身交互视频卡片，点击预览挂载 B 站播放器 iframe
    const embedCard = host.querySelector(".walker-embed-card-wrap") as HTMLElement | null;
    expect(embedCard).toBeTruthy();
    expect(embedCard?.querySelectorAll(".walker-media-handle").length).toBe(2);
    const playBtn = embedCard?.querySelector(".walker-embed-play-btn") as HTMLButtonElement | null;
    expect(playBtn?.textContent).toContain("BV193JS62EPF");
    playBtn?.click();
    const iframe = embedCard?.querySelector("iframe.walker-embed-iframe") as HTMLIFrameElement | null;
    expect(iframe?.src).toContain("https://player.bilibili.com/player.html?bvid=BV193JS62EPF");

    // 4) 导出 Markdown 完整保留 #w=&h=&d=&poster=&scale=（不丢失、不转义 &）
    const exported = normalizeMilkdownMarkdown(crepe.getMarkdown());
    expect(exported).toContain(imgUrl);
    expect(exported).toContain(videoUrl);

    await crepe.destroy();
    host.remove();
  });

  it("还原任务清单 - [ ] / - [x] 的反斜杠转义，同时保持围栏代码块内原样", () => {
    expect(unescapeTaskListMarker("- \\[ \\] 检查输入目录")).toBe("- [ ] 检查输入目录");
    expect(unescapeTaskListMarker("  * \\[x] 核对输出文件")).toBe("  * [x] 核对输出文件");

    const input = [
      "## 脱敏试跑基线与人工验收清单",
      "",
      "- \\[ \\] 核对 `./inputs/sources/*.md` 只读未改写",
      "- \\[X\\] 抽检摘要输出符合预期",
      "",
      "```md",
      "- \\[ \\] 围栏内保持原样",
      "```",
      "",
    ].join("\n");

    const normalized = normalizeMilkdownMarkdown(input);
    expect(normalized).toContain("- [ ] 核对 `./inputs/sources/*.md` 只读未改写");
    expect(normalized).toContain("- [X] 抽检摘要输出符合预期");
    expect(normalized).toContain("```md\n- \\[ \\] 围栏内保持原样\n```");
  });

  it("G6-3g：投影期本地路径反引号护栏保护下划线/星号路径，豁免已包裹代码、父目录 ../ 路径、Markdown 链接与围栏", () => {
    const input = [
      "读取 ./inputs/raw\\_data\\_2026/\\*.md 并输出到 ./outputs/briefs/daily\\_report.md。",
      "已有反引号 `./inputs/keep_me/*.md` 与链接 [说明](./inputs/readme_v1.md) 均不重复包裹。",
      "禁止访问 ../inputs/foo.md 与 ../../.ssh/id_ed25519。",
      "加粗 **./inputs/bold_file.md** 不吞掉加粗星号。",
      "",
      "```text",
      "./inputs/in_fence_raw.md",
      "```",
      "",
    ].join("\n");

    const protectedMd = protectInlineWorkspacePaths(input);
    expect(protectedMd).toContain("读取 `./inputs/raw_data_2026/*.md` 并输出到 `./outputs/briefs/daily_report.md`。");
    expect(protectedMd).toContain("已有反引号 `./inputs/keep_me/*.md` 与链接 [说明](./inputs/readme_v1.md) 均不重复包裹。");
    expect(protectedMd).toContain("禁止访问 ../inputs/foo.md 与 ../../.ssh/id_ed25519。");
    expect(protectedMd).toContain("加粗 **`./inputs/bold_file.md`** 不吞掉加粗星号。");
    expect(protectedMd).toContain("```text\n./inputs/in_fence_raw.md\n```");
  });

  it("G6-3g：4 份真实生产工作流经 CrepeBuilder + normalizeMilkdownMarkdown 往返后 100% 通过 @walker/shared 校验", async () => {
    const workflowsDir = path.join(REPO_ROOT, "content/workflows");
    const host = document.createElement("div");
    document.body.appendChild(host);

    try {
      for (const slug of REAL_WORKFLOW_SLUGS) {
        const filePath = path.join(workflowsDir, `${slug}.md`);
        const rawFile = fs.readFileSync(filePath, "utf8");
        const { yaml, frontmatter, body } = splitFrontmatterAndBody(rawFile);

        const crepe = new CrepeBuilder({ root: host, defaultValue: body }).addFeature(placeholder, { text: "开始写作…" });
        await crepe.create();
        const roundTrippedBody = protectInlineWorkspacePaths(normalizeMilkdownMarkdown(crepe.getMarkdown()));
        await crepe.destroy();

        // 验收清单任务项必须保持合法 `- [ ]` 语法（不被转义为 `- \[ \]`）
        expect(roundTrippedBody).not.toMatch(/^\s*[-*+]\s+\\\[/m);
        expect(roundTrippedBody.match(/^\s*[-*+]\s+\[[ xX]\]\s+\S/gm)?.length ?? 0).toBeGreaterThanOrEqual(2);

        const rebuilt = `---\n${yaml}\n---\n\n${roundTrippedBody}`;
        const validation = await validateWorkflowPackParts({
          rawInput: rebuilt,
          frontmatter,
          body: roundTrippedBody,
        });
        expect(validation, `工作流 ${slug} 往返后校验失败`).toMatchObject({ ok: true });
      }
    } finally {
      host.remove();
    }
  });

  it("纯视频文章二次打开时自动补齐文末空段落，且选中视频后回车/输入不覆盖视频", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const videoMd =
      "![DoraZoom 2026-12-14 084318](https://media.iwalk.pro/media/videos/4f06dfed04f0d21a4c7e2cd2.mp4#w=2560&h=1440&d=1&poster=https%3A%2F%2Fmedia.iwalk.pro%2Fmedia%2Fposters%2F4e72b62db3f81a90df8cd7e8.webp&scale=78)";

    try {
      const crepe = new CrepeBuilder({ root: host, defaultValue: videoMd })
        .addFeature(imageBlock)
        .addFeature(walkerMediaFeature)
        .addFeature(placeholder, { text: "开始写作…" });
      await crepe.create();
      // 等待 view() 中的 microtask 补齐文末空段
      await Promise.resolve();

      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        expect(view.state.doc.childCount).toBe(2);
        expect(view.state.doc.firstChild?.type.name).toBe("image-block");
        expect(view.state.doc.lastChild?.type.name).toBe("paragraph");

        // 模拟用户误点选中视频块后按 Enter：应将光标落到视频下方段落，而不是覆盖视频
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
        const handled = view.someProp("handleKeyDown", (fn) => fn(view, new KeyboardEvent("keydown", { key: "Enter" })));
        expect(handled).toBe(true);
        expect(view.state.selection.from).toBeGreaterThan(1);

        // 在视频下方段落写入文字
        view.dispatch(view.state.tr.insertText("这是补充在视频下方的说明文字。"));
      });

      const out = normalizeMilkdownMarkdown(crepe.getMarkdown());
      expect(out).toContain(videoMd);
      expect(out).toContain("这是补充在视频下方的说明文字。");
      await crepe.destroy();
    } finally {
      host.remove();
    }
  });

  it("restores remark-stringify backslash-escaped bare URLs outside code fences and inline code", () => {
    const raw = [
      "https\\://www\\.bilibili.com/video/BV193JS62EPF/?spm\\_id\\_from=333\\.1007\\&vd\\_source=1",
      "",
      "行内代码保持原样：`https\\://www\\.example.com/`",
      "",
      "```md",
      "https\\://www\\.example.com/in-fence",
      "```",
    ].join("\n");
    const out = normalizeMilkdownMarkdown(raw);
    expect(out).toContain("https://www.bilibili.com/video/BV193JS62EPF/?spm_id_from=333.1007&vd_source=1");
    expect(out).toContain("`https\\://www\\.example.com/`");
    expect(out).toContain("https\\://www\\.example.com/in-fence");
  });
});
