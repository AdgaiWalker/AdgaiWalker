import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MarkdownPreview } from "./MarkdownPreview";
it("保留 Markdown 正文，隔离脚本、HTML 事件、表单和远端图片", () => {
  const { container } = render(
    <MarkdownPreview
      raw={
        '---\ntitle: 标题\n---\n# 正文\n<script>window.hacked=1</script><img src="https://external/a" onerror="alert(1)"><a href="javascript:alert(1)">坏链接</a><form><input/></form><iframe src="/api/agents"/>'
      }
    />,
  );
  expect(container.querySelector("h1")?.textContent).toBe("正文");
  expect(
    container.querySelector(
      'script,img,form,input,iframe,[onerror],[href^="javascript:"]',
    ),
  ).toBeNull();
});

it("单次回车渲染为 <br>，空一行分为独立段落", () => {
  const { container } = render(
    <MarkdownPreview raw={"---\ntitle: 换行\n---\n第一行\n第二行\n\n第三段"} />,
  );
  const paragraphs = container.querySelectorAll("p");
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]?.querySelector("br")).not.toBeNull();
  expect(paragraphs[0]?.textContent).toBe("第一行第二行");
  expect(paragraphs[1]?.textContent).toBe("第三段");
});
