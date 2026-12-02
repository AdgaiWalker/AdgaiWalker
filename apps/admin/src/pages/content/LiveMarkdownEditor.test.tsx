import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LiveMarkdownEditor, type LiveMarkdownEditorHandle } from "./LiveMarkdownEditor";

describe("LiveMarkdownEditor（轻量 Markdown 文本画布 + WikiLink 插入）", () => {
  it("支持正文编辑、suggest 按键拦截与 replaceRange 双链插入", () => {
    const onChange = vi.fn();
    const onSuggestKeyDown = vi.fn(() => true);
    const ref = createRef<LiveMarkdownEditorHandle>();
    render(<LiveMarkdownEditor ref={ref} value={"参考 [[fo"} onChange={onChange} onSuggestKeyDown={onSuggestKeyDown} />);

    const box = screen.getByRole("textbox", { name: "文章正文" });
    fireEvent.change(box, { target: { value: "参考 [[foo" } });
    expect(onChange).toHaveBeenCalledWith("参考 [[foo");

    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSuggestKeyDown).toHaveBeenCalled();

    ref.current!.replaceRange(3, 8, "[[foo|目标]]", 13);
    expect(onChange).toHaveBeenLastCalledWith("参考 [[foo|目标]]");
  });
});
