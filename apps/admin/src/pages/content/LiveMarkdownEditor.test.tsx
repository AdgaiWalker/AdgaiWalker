import { EditorView } from "@codemirror/view";
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LiveMarkdownEditor } from "./LiveMarkdownEditor";

describe("LiveMarkdownEditor（Obsidian 所见即所得单画布）", () => {
  it("实时样式化标题，并在光标离开时隐藏语法标记、回到该行时自动显露", async () => {
    const doc = "# 一级标题\n\n正文里有 **重点** 与 [[first-post|首篇]] 和 #AI\n";
    const { container } = render(
      <LiveMarkdownEditor forceCodeMirror value={doc} onChange={vi.fn()} />,
    );

    const cmDom = container.querySelector(".cm-content");
    expect(cmDom).not.toBeNull();
    const view = EditorView.findFromDOM(cmDom as HTMLElement);
    expect(view).not.toBeNull();

    // 默认光标在第 1 行：第 1 行保留 `# ` 供编辑，第 3 行语法标记隐藏仅露Rendered text
    expect(container.querySelector(".cm-md-h1")?.textContent).toContain("# 一级标题");
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("重点");
    expect(container.querySelector(".cm-md-wikilink")?.textContent).toBe("首篇");
    expect(container.querySelector(".cm-md-tag")?.textContent).toBe("#AI");

    // 把光标移到第 3 行：第 1 行 `# ` 隐藏，第 3 行 `**重点**` 与 `[[first-post|首篇]]` 显露源码标记
    view!.dispatch({ selection: { anchor: doc.indexOf("重点") } });
    await waitFor(() => {
      expect(container.querySelector(".cm-md-h1")?.textContent).toBe("一级标题");
      expect(container.querySelector(".cm-md-strong")?.textContent).toBe("**重点**");
      expect(container.querySelector(".cm-md-wikilink")?.textContent).toBe("[[first-post|首篇]]");
    });
  });
});
