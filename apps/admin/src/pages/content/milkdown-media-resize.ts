/**
 * 编辑器媒体块共用轻 DOM 构造器与左右双边等比缩放手柄（高内聚、零框架依赖）。
 */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: {
    className?: string;
    text?: string;
    title?: string;
    attrs?: Record<string, string>;
  } = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.title !== undefined) node.title = props.title;
  if (props.attrs) {
    for (const [k, v] of Object.entries(props.attrs)) node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child != null) node.append(child);
  }
  return node;
}

export function attachEdgeResizeHandles(options: {
  frameEl: HTMLElement;
  containerEl: HTMLElement;
  minPct: number;
  getCurrentPct: () => number;
  onCommitPct: (pct: number) => void;
}): { updateSizeText: (pct: number) => void } {
  const { frameEl, containerEl, minPct, getCurrentPct, onCommitPct } = options;

  const sizePill = el("span", {
    className: "walker-media-size-pill tabular-nums",
    text: `${getCurrentPct()}%`,
    attrs: { "aria-hidden": "true" },
  });
  frameEl.appendChild(sizePill);

  const createHandle = (side: "left" | "right") => {
    const handle = el(
      "div",
      {
        className: `walker-media-handle walker-media-handle-${side}`,
        title: "拖动调整大小 · 双击还原 100%",
        attrs: {
          role: "separator",
          "aria-orientation": "vertical",
          "aria-label": side === "left" ? "拖动左侧边缘调整宽度" : "拖动右侧边缘调整宽度",
        },
      },
      el("span", { className: "walker-media-handle-bar" }),
    );

    let dragging = false;
    let startX = 0;
    let startWidth = 0;
    let containerWidth = 1;
    let livePct = getCurrentPct();

    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      startX = e.clientX;
      startWidth = frameEl.getBoundingClientRect().width;
      containerWidth = Math.max(220, containerEl.getBoundingClientRect().width);
      livePct = getCurrentPct();
      sizePill.textContent = `${livePct}%`;
      frameEl.classList.add("is-resizing");
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        // jsdom 环境忽略指针捕获
      }
    });

    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      const dx = e.clientX - startX;
      const nextWidth = startWidth + (side === "right" ? dx * 2 : -dx * 2);
      let nextPct = Math.min(100, Math.max(minPct, Math.round((nextWidth / containerWidth) * 100)));
      if (nextPct >= 97) nextPct = 100;
      else if (Math.abs(nextPct - 50) <= 1) nextPct = 50;
      livePct = nextPct;
      frameEl.style.width = `${nextPct}%`;
      sizePill.textContent = `${nextPct}%`;
    });

    const finishDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      e.preventDefault();
      e.stopPropagation();
      frameEl.classList.remove("is-resizing");
      try {
        if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      } catch {
        // 忽略释放异常
      }
      onCommitPct(livePct);
    };

    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
    handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      frameEl.style.width = "100%";
      sizePill.textContent = "100%";
      onCommitPct(100);
    });

    frameEl.appendChild(handle);
  };

  createHandle("left");
  createHandle("right");
  return { updateSizeText: (pct) => { sizePill.textContent = `${pct}%`; } };
}
