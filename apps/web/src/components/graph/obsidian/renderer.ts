/**
 * 图谱渲染器 —— 逐条对齐**应用本体**（`app.js` 的 `AQ` 渲染器 / `xQ` 节点 / `TQ` 连线）。
 *
 * 关键公式（全部来自应用源码，非推测）：
 *   节点半径  `getSize() = fNodeSizeMult * clamp(3*sqrt(weight+1), 8, 30)`
 *   世界缩放  `setScale(e): nodeScale = sqrt(1/e)`
 *   文字透明  `textAlpha = clamp(log2(scale) + 1 - fTextShowMult, 0, 1)`
 *   标签字号  `14 + size/4`（世界坐标）；标签纵向 `(size+5)*nodeScale + moveText/scale`
 *   标签位移  `moveText` 缓动到 15（高亮）或 0
 *   标签缩放  常规 `nodeScale`；**高亮且 scale<1 时用 `1/scale`**
 *   边线宽    `fLineSizeMult / scale`
 *   边透明度  目标 `1` 或 `fQ(.2)`（高亮时非关联边），由 `lerp(keep .9)` 缓动
 *   箭头透明  目标 `c * clamp(2*(scale - 0.3), 0, 1)`
 *   反向重复边  若 `target.reverse[source]` 存在且 `source.id < target.id` 则不画
 *   命中/剔除  半径 `size*nodeScale (+1)`；标签剔除盒 600×200
 */
import {
  DIM_ALPHA,
  EDGE_ZOOM_FADE_RATE,
  EDGE_ZOOM_FADE_SCALE,
  FALLBACK_PALETTE,
  LABEL_ALPHA_LOG_OFFSET,
  LABEL_FONT_BASE,
  LABEL_FONT_SIZE_DIVISOR,
  LABEL_OFFSET_PADDING,
  LABEL_SELECTED_OFFSET,
  NODE_SIZE_FACTOR,
  NODE_SIZE_MAX,
  NODE_SIZE_MIN,
  type GraphColorKey,
} from './constants';
import {
  REVEAL_MIN_SCALE,
  revealFactor,
  type RenderReveal,
} from './reveal';

export {
  REVEAL_FADE_MS,
  REVEAL_FADE_REDUCED_MS,
  REVEAL_MIN_SCALE,
  REVEAL_STAGGER_MAX_MS,
  REVEAL_STAGGER_MIN_MS,
  REVEAL_TOTAL_BUDGET_MS,
  revealFactor,
  revealStaggerFor,
  type RenderReveal,
} from './reveal';

const ANIMATION_EPSILON = 0.001;
const ARROW_ANGLE_SPREAD = 0.4;
const ARROW_HEAD_MIN_PX = 6;
const ARROW_HEAD_WIDTH_MULT = 4;
const LABEL_FONT_STACK = 'ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, "Microsoft YaHei Light", sans-serif';

/** 与原实现的 lerp 同义：keep 默认 0.9 → 每帧移动 10% */
function lerp(from: number, to: number, keep = 0.9): number {
  return from * keep + to * (1 - keep);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export type RenderPalette = Record<GraphColorKey, string>;

export const DEFAULT_RENDER_PALETTE: RenderPalette = { ...FALLBACK_PALETTE };

export type RenderNode = {
  x: number;
  y: number;
  /** `getRelated().length`：无向邻居数，节点大小的唯一依据 */
  weight: number;
  /** 已解析好的填充色（分组自定义色 > 类型语义色） */
  color: string;
  label: string;
  /** 逐帧缓动的淡出值（高亮 / 变暗） */
  fadeAlpha: number;
  /** Animate 的淡入进度 0→1，与高亮 `fadeAlpha` 相乘生效。 */
  reveal: number;
  /** 对应应用的 `moveText` */
  moveText: number;
};

export type RenderLink = {
  source: number;
  target: number;
  /** 反向重复边抑制：true 表示本方向不画 */
  suppressed: boolean;
  /** 逐帧缓动的透明度 */
  alpha: number;
  /** 逐帧缓动的箭头透明度 */
  arrowAlpha: number;
};

export type RenderState = {
  nodes: RenderNode[];
  links: RenderLink[];
  /** 高亮节点下标；-1 表示无高亮 */
  selected: number;
  /** 1 = 与高亮节点直接相关（自身或相邻） */
  related: Uint8Array;
  scale: number;
  panX: number;
  panY: number;
  palette: RenderPalette;
  textFadeMultiplier: number;
  lineSizeMultiplier: number;
  showArrow: boolean;
  /** 每个节点的显示尺寸（世界单位），由引擎按 getSize 预计算 */
  nodeSizes: number[];
  /** 画布尺寸（设备像素），用于视口剔除 */
  width: number;
  height: number;
  /** 当前时刻（`performance.now()`），供 Animate 求值 */
  now: number;
  /** Animate 时间轴；null 表示无动画（所有节点按已完成处理） */
  reveal: RenderReveal | null;
};

export type RenderResult = {
  /** 是否仍有元素在缓动（用于决定下一帧是否必须重绘） */
  animating: boolean;
};

export function nodeSizeFor(
  weight: number,
  nodeSizeMultiplier: number,
  minimum = NODE_SIZE_MIN,
  maximum = NODE_SIZE_MAX,
): number {
  return (
    nodeSizeMultiplier *
    Math.max(minimum, Math.min(Math.sqrt(weight + 1) * NODE_SIZE_FACTOR, maximum))
  );
}

/** `setScale`：nodeScale 与 textAlpha 出自同一处，必须一起更新 */
export function textAlphaFor(scale: number, textFadeMultiplier: number): number {
  return clamp(
    Math.log(scale) / Math.log(2) + LABEL_ALPHA_LOG_OFFSET - textFadeMultiplier,
    0,
    1,
  );
}

function inViewport(
  state: RenderState,
  worldX: number,
  worldY: number,
  radius: number,
): boolean {
  const { scale, panX, panY, width, height } = state;
  const screenX = worldX * scale + panX;
  const screenY = worldY * scale + panY;
  const screenRadius = radius * scale;
  return (
    screenX + screenRadius >= 0 &&
    screenX - screenRadius <= width &&
    screenY + screenRadius >= 0 &&
    screenY - screenRadius <= height
  );
}

/**
 * 在画连线前先更新每个节点的当前帧 `reveal`，避免连线落后节点一帧。
 */
function advanceNodeReveals(
  nodes: RenderNode[],
  now: number,
  reveal: RenderReveal | null,
): boolean {
  let animating = false;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    node.reveal = revealFactor(now, reveal, i);
    if (node.reveal > ANIMATION_EPSILON && node.reveal < 1) {
      animating = true;
    }
  }
  return animating;
}

function drawLinks(
  ctx: CanvasRenderingContext2D,
  state: RenderState,
  nodeScale: number,
  arrowFade: number,
): boolean {
  const { nodes, links, selected, scale, palette, lineSizeMultiplier, showArrow, nodeSizes } = state;
  const hasHighlight = selected >= 0;
  let animating = false;

  for (const link of links) {
    const a = nodes[link.source]!;
    const b = nodes[link.target]!;
    const incident = hasHighlight && (link.source === selected || link.target === selected);
    const targetAlpha = !hasHighlight || incident ? 1 : DIM_ALPHA;
    const targetArrow = targetAlpha * arrowFade;

    const nextAlpha = lerp(link.alpha, targetAlpha);
    const nextArrow = lerp(link.arrowAlpha, targetArrow);
    if (Math.abs(nextAlpha - link.alpha) > ANIMATION_EPSILON) animating = true;
    if (Math.abs(nextArrow - link.arrowAlpha) > ANIMATION_EPSILON) animating = true;
    link.alpha = nextAlpha;
    link.arrowAlpha = nextArrow;

    if (link.suppressed) continue;

    const linkReveal = Math.min(a.reveal, b.reveal);
    if (linkReveal <= ANIMATION_EPSILON) continue;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const ar = nodeSizes[link.source]! * nodeScale;
    const br = nodeSizes[link.target]! * nodeScale;
    const x1 = a.x + (dx * ar) / length;
    const y1 = a.y + (dy * ar) / length;
    const x2 = b.x - (dx * br) / length;
    const y2 = b.y - (dy * br) / length;

    const lineWidth = lineSizeMultiplier / scale;
    if (!inViewport(state, (a.x + b.x) / 2, (a.y + b.y) / 2, Math.max(ar, br) + 1)) {
      continue;
    }
    ctx.globalAlpha = link.alpha * linkReveal;
    ctx.strokeStyle = incident ? palette.lineHighlight : palette.line;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    if (showArrow && link.arrowAlpha > ANIMATION_EPSILON) {
      const angle = Math.atan2(dy, dx);
      const head = Math.max(ARROW_HEAD_MIN_PX, lineWidth * ARROW_HEAD_WIDTH_MULT);
      ctx.globalAlpha = link.arrowAlpha * linkReveal;
      ctx.fillStyle = palette.arrow;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - Math.cos(angle - ARROW_ANGLE_SPREAD) * head,
        y2 - Math.sin(angle - ARROW_ANGLE_SPREAD) * head,
      );
      ctx.lineTo(
        x2 - Math.cos(angle + ARROW_ANGLE_SPREAD) * head,
        y2 - Math.sin(angle + ARROW_ANGLE_SPREAD) * head,
      );
      ctx.closePath();
      ctx.fill();
    }
  }

  return animating;
}

function drawNodes(
  ctx: CanvasRenderingContext2D,
  state: RenderState,
  nodeScale: number,
): boolean {
  const { nodes, selected, related, scale, palette, nodeSizes } = state;
  const hasHighlight = selected >= 0;
  let animating = false;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const isSelected = i === selected;
    const isRelated = !hasHighlight || related[i] === 1;
    const nextFade = lerp(node.fadeAlpha, isRelated ? 1 : DIM_ALPHA);
    if (Math.abs(nextFade - node.fadeAlpha) > ANIMATION_EPSILON) animating = true;
    node.fadeAlpha = nextFade;

    if (node.reveal <= ANIMATION_EPSILON) continue;

    const size =
      nodeSizes[i]! *
      nodeScale *
      (REVEAL_MIN_SCALE + (1 - REVEAL_MIN_SCALE) * node.reveal);
    if (!isSelected && !inViewport(state, node.x, node.y, size + 1)) continue;

    ctx.globalAlpha = node.fadeAlpha * node.reveal;
    ctx.fillStyle = isSelected ? palette.fillHighlight : node.color;
    ctx.beginPath();
    ctx.arc(node.x, node.y, size, 0, Math.PI * 2);
    ctx.fill();

    if (isSelected) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = palette.circle;
      ctx.lineWidth = Math.max(1, 1 / scale);
      ctx.beginPath();
      ctx.arc(node.x, node.y, size + 2 / scale, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  return animating;
}

function drawLabels(
  ctx: CanvasRenderingContext2D,
  state: RenderState,
  nodeScale: number,
  textAlpha: number,
): boolean {
  const { nodes, selected, scale, palette, nodeSizes } = state;
  let animating = false;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (!node.label) continue;
    const isSelected = i === selected;

    const nextMove = lerp(node.moveText, isSelected ? LABEL_SELECTED_OFFSET : 0);
    if (Math.abs(nextMove - node.moveText) > ANIMATION_EPSILON) animating = true;
    node.moveText = nextMove;

    const alpha = isSelected ? 1 : textAlpha * node.fadeAlpha * node.reveal;
    if (alpha <= ANIMATION_EPSILON) continue;

    const worldSize = nodeSizes[i]!;
    if (!isSelected && !inViewport(state, node.x, node.y, worldSize + 2)) {
      continue;
    }

    const fontScale = isSelected && scale < 1 ? 1 : nodeScale;
    const fontPx = (LABEL_FONT_BASE + worldSize / LABEL_FONT_SIZE_DIVISOR) * fontScale;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = palette.text;
    ctx.font = `${fontPx}px ${LABEL_FONT_STACK}`;
    ctx.fillText(
      node.label,
      node.x,
      node.y + (worldSize + LABEL_OFFSET_PADDING) * nodeScale + nextMove / scale,
    );
  }

  return animating;
}

export function renderGraph(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: RenderState,
): RenderResult {
  const nodeScale = Math.sqrt(1 / state.scale);
  const textAlpha = textAlphaFor(state.scale, state.textFadeMultiplier);
  const arrowFade = clamp((state.scale - EDGE_ZOOM_FADE_SCALE) * EDGE_ZOOM_FADE_RATE, 0, 1);

  const revealAnimating = advanceNodeReveals(state.nodes, state.now, state.reveal);

  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(state.panX, state.panY);
  ctx.scale(state.scale, state.scale);

  const linksAnimating = drawLinks(ctx, state, nodeScale, arrowFade);
  const nodesAnimating = drawNodes(ctx, state, nodeScale);
  const labelsAnimating = drawLabels(ctx, state, nodeScale, textAlpha);

  ctx.restore();
  ctx.globalAlpha = 1;
  return { animating: revealAnimating || linksAnimating || nodesAnimating || labelsAnimating };
}
