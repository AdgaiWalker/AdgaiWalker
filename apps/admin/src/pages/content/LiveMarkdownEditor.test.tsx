import { createRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LiveMarkdownEditorHandle } from "./LiveMarkdownEditor";
import { MilkdownCrepeCanvas } from "./MilkdownCrepeCanvas";
import { WikiLinkSuggest } from "./WikiLinkSuggest";

describe("MilkdownCrepeCanvas & WikiLinkSuggest（所见即所得画布 + 双链光标补全）", () => {
  it("挂载 Crepe 编辑器并支持 replaceRange 与 IME 保护下的 suggest 按键拦截", async () => {
    const onChange = vi.fn();
    const onSuggestKeyDown = vi.fn(() => true);
    const ref = createRef<LiveMarkdownEditorHandle>();

    render(
      <MilkdownCrepeCanvas
        ref={ref}
        value={"参考 [[fo"}
        onChange={onChange}
        onSuggestKeyDown={onSuggestKeyDown}
      />,
    );

    const editable = await waitFor(() => {
      const host = document.querySelector('.walker-crepe[data-editor-ready="true"]');
      expect(host).not.toBeNull();
      const el = host?.querySelector(".ProseMirror") as HTMLElement | null;
      expect(el).not.toBeNull();
      expect(el?.getAttribute("aria-label")).toBe("文章正文");
      return el!;
    });

    // replaceRange 在 ProseMirror pos 4..8 精确替换 "[[fo" -> "[[foo]]" 并还原双链语法
    ref.current!.replaceRange(4, 8, "[[foo]]", 11);
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith("参考 [[foo]]\n");
    });

    // 组词中的 Enter 以及 500ms WebKit IME 窗口内不得被当成建议菜单确认键
    fireEvent.compositionStart(editable);
    fireEvent.keyDown(editable, { key: "Enter", keyCode: 229 });
    expect(onSuggestKeyDown).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editable);
    fireEvent.keyDown(editable, { key: "Enter", keyCode: 13 });
    expect(onSuggestKeyDown).not.toHaveBeenCalled();

    // Tab / 方向键与非 IME 状态按键可交给双链建议拦截处理
    fireEvent.keyDown(editable, { key: "Tab" });
    expect(onSuggestKeyDown).toHaveBeenCalledTimes(1);
  });

  it("WikiLinkSuggest 基于 ProseMirror 节点 contextText 与 basePos 计算替换区间", () => {
    const onSelect = vi.fn();
    let handler: (e: KeyboardEvent) => boolean = () => false;

    render(
      <WikiLinkSuggest
        cursor={11}
        text={"第一行\ufffc参考 [[de"}
        basePos={12}
        coords={{ top: 64, left: 28 }}
        body={""}
        currentSlug="current-post"
        items={[
          { slug: "design-principles", title: "设计原则" },
          { slug: "current-post", title: "当前" },
        ]}
        onSelect={onSelect}
        bindKeyHandler={(fn) => { handler = fn; }}
      />,
    );

    expect(screen.getByRole("option", { name: /设计原则/ })).toBeTruthy();
    expect(handler(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(true);
    expect(onSelect).toHaveBeenCalledWith(19, 23, "[[design-principles]]", 40);
  });
});
