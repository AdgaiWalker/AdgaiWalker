import { CrepeBuilder } from "@milkdown/crepe/builder";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { replaceAll } from "@milkdown/kit/utils";
import { describe, expect, it } from "vitest";
import { normalizeMilkdownMarkdown } from "./milkdown-markdown";

describe("milkdown-markdown（Crepe 往返归一化与双链保护）", () => {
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
});
