/**
 * 图谱渲染器 —— 对齐 Obsidian 节点大小、文字淡入与高亮缓动公式。
 */
import {
  DIM_ALPHA,
  FALLBACK_PALETTE,
  LABEL_ALPHA_LOG_OFFSET,
  LABEL_FONT_BASE,
  LABEL_FONT_SIZE_DIVISOR,
  LABEL_OFFSET_PADDING,
  LABEL_SELECTED_OFFSET,
  LINE_SIZE_MULTIPLIER,
  NODE_SIZE_FACTOR,
  NODE_SIZE_MAX,
  NODE_SIZE_MIN,
  TEXT_FADE_MULTIPLIER,
  type GraphColorKey,
} from './constants';

const ANIMATION_EPSILON = 0.001;
const LABEL_FONT_STACK = 'ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, "Microsoft YaHei Light", sans-serif';

const lerp = (from: number, to: number, keep = 0.9) => from * keep + to * (1 - keep);
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export type RenderPalette = Record<GraphColorKey, string>;
export const DEFAULT_RENDER_PALETTE: RenderPalette = { ...FALLBACK_PALETTE };

export type RenderNode = {
  x: number;
  y: number;
  weight: number;
  color: string;
  label: string;
  fadeAlpha: number;
  moveText: number;
};

export type RenderLink = {
  source: number;
  target: number;
  suppressed: boolean;
  alpha: number;
};

export type RenderState = {
  nodes: RenderNode[];
  links: RenderLink[];
  selected: number;
  related: Uint8Array;
  scale: number;
  panX: number;
  panY: number;
  palette: RenderPalette;
  nodeSizes: number[];
  width: number;
  height: number;
};

export function nodeSizeFor(weight: number, mult = 1): number {
  return mult * Math.max(NODE_SIZE_MIN, Math.min(Math.sqrt(weight + 1) * NODE_SIZE_FACTOR, NODE_SIZE_MAX));
}

export function textAlphaFor(scale: number, textFadeMultiplier = TEXT_FADE_MULTIPLIER): number {
  return clamp(Math.log(scale) / Math.log(2) + LABEL_ALPHA_LOG_OFFSET - textFadeMultiplier, 0, 1);
}

function inViewport(state: RenderState, wx: number, wy: number, radius: number): boolean {
  const sx = wx * state.scale + state.panX;
  const sy = wy * state.scale + state.panY;
  const sr = radius * state.scale;
  return sx + sr >= 0 && sx - sr <= state.width && sy + sr >= 0 && sy - sr <= state.height;
}

function segmentInViewport(
  state: RenderState,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  pad: number,
): boolean {
  const minX = Math.min(ax, bx) - pad;
  const maxX = Math.max(ax, bx) + pad;
  const minY = Math.min(ay, by) - pad;
  const maxY = Math.max(ay, by) + pad;
  return (
    maxX * state.scale + state.panX >= 0 &&
    minX * state.scale + state.panX <= state.width &&
    maxY * state.scale + state.panY >= 0 &&
    minY * state.scale + state.panY <= state.height
  );
}

export function renderGraph(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: RenderState,
): boolean {
  const nodeScale = Math.sqrt(1 / state.scale);
  const textAlpha = textAlphaFor(state.scale, TEXT_FADE_MULTIPLIER);
  const { nodes, links, selected, related, scale, panX, panY, palette, nodeSizes } = state;
  const hasHighlight = selected >= 0;
  let animating = false;

  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(panX, panY);
  ctx.scale(scale, scale);

  // Links
  const lineWidth = LINE_SIZE_MULTIPLIER / scale;
  for (const link of links) {
    const a = nodes[link.source]!;
    const b = nodes[link.target]!;
    const incident = hasHighlight && (link.source === selected || link.target === selected);
    const nextAlpha = lerp(link.alpha, !hasHighlight || incident ? 1 : DIM_ALPHA);
    if (Math.abs(nextAlpha - link.alpha) > ANIMATION_EPSILON) animating = true;
    link.alpha = nextAlpha;
    if (link.suppressed) continue;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const ar = nodeSizes[link.source]! * nodeScale;
    const br = nodeSizes[link.target]! * nodeScale;
    if (!segmentInViewport(state, a.x, a.y, b.x, b.y, Math.max(ar, br) + 1)) continue;
    ctx.globalAlpha = link.alpha;
    ctx.strokeStyle = incident ? palette.lineHighlight : palette.line;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(a.x + (dx * ar) / len, a.y + (dy * ar) / len);
    ctx.lineTo(b.x - (dx * br) / len, b.y - (dy * br) / len);
    ctx.stroke();
  }

  // Nodes
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const isSelected = i === selected;
    const nextFade = lerp(node.fadeAlpha, !hasHighlight || related[i] === 1 ? 1 : DIM_ALPHA);
    if (Math.abs(nextFade - node.fadeAlpha) > ANIMATION_EPSILON) animating = true;
    node.fadeAlpha = nextFade;

    const size = nodeSizes[i]! * nodeScale;
    if (!isSelected && !inViewport(state, node.x, node.y, size + 1)) continue;
    ctx.globalAlpha = node.fadeAlpha;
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

  // Labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (!node.label) continue;
    const isSelected = i === selected;
    const nextMove = lerp(node.moveText, isSelected ? LABEL_SELECTED_OFFSET : 0);
    if (Math.abs(nextMove - node.moveText) > ANIMATION_EPSILON) animating = true;
    node.moveText = nextMove;

    const alpha = isSelected ? 1 : textAlpha * node.fadeAlpha;
    if (alpha <= ANIMATION_EPSILON) continue;
    const worldSize = nodeSizes[i]!;
    const fontScale = isSelected && scale < 1 ? 1 : nodeScale;
    const fontSize = (LABEL_FONT_BASE + worldSize / LABEL_FONT_SIZE_DIVISOR) * fontScale;
    if (!isSelected && !inViewport(state, node.x, node.y, worldSize * nodeScale + fontSize * 3)) continue;

    ctx.globalAlpha = alpha;
    ctx.fillStyle = palette.text;
    ctx.font = `${fontSize}px ${LABEL_FONT_STACK}`;
    ctx.fillText(node.label, node.x, node.y + (worldSize + LABEL_OFFSET_PADDING) * nodeScale + nextMove / scale);
  }

  ctx.restore();
  ctx.globalAlpha = 1;
  return animating;
}
