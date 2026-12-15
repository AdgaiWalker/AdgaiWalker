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
const TWO_PI = Math.PI * 2;
const FONT_CACHE_MAX = 256;
const LABEL_FONT_STACK = 'ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, "Microsoft YaHei Light", sans-serif';

const fontCache = new Map<number, string>();
const dimSegments: number[] = [];
const hiSegments: number[] = [];
const animSegments: number[] = [];
const animHiSegments: number[] = [];
const opaqueNodesByColor = new Map<string, number[]>();

function getLabelFont(fontSize: number): string {
  let font = fontCache.get(fontSize);
  if (font === undefined) {
    if (fontCache.size >= FONT_CACHE_MAX) fontCache.clear();
    font = `${fontSize}px ${LABEL_FONT_STACK}`;
    fontCache.set(fontSize, font);
  }
  return font;
}

function strokeSegmentBatch(ctx: CanvasRenderingContext2D, segments: readonly number[]): void {
  ctx.beginPath();
  for (let i = 0; i < segments.length; i += 4) {
    ctx.moveTo(segments[i]!, segments[i + 1]!);
    ctx.lineTo(segments[i + 2]!, segments[i + 3]!);
  }
  ctx.stroke();
}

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
  ctx.lineWidth = lineWidth;
  dimSegments.length = 0;
  hiSegments.length = 0;
  animSegments.length = 0;
  animHiSegments.length = 0;
  let hasNormalOpaque = false;
  ctx.beginPath();

  for (let i = 0; i < links.length; i += 1) {
    const link = links[i]!;
    const a = nodes[link.source]!;
    const b = nodes[link.target]!;
    const incident = hasHighlight && (link.source === selected || link.target === selected);
    const nextAlpha = lerp(link.alpha, !hasHighlight || incident ? 1 : DIM_ALPHA);
    if (Math.abs(nextAlpha - link.alpha) > ANIMATION_EPSILON) animating = true;
    link.alpha = nextAlpha;
    if (link.suppressed) continue;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ar = nodeSizes[link.source]! * nodeScale;
    const br = nodeSizes[link.target]! * nodeScale;
    if (!segmentInViewport(state, a.x, a.y, b.x, b.y, Math.max(ar, br) + 1)) continue;

    const ax = a.x + (dx * ar) / len;
    const ay = a.y + (dy * ar) / len;
    const bx = b.x - (dx * br) / len;
    const by = b.y - (dy * br) / len;

    if (!incident && nextAlpha === 1) {
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      hasNormalOpaque = true;
    } else if (!incident && Math.abs(nextAlpha - DIM_ALPHA) <= ANIMATION_EPSILON) {
      dimSegments.push(ax, ay, bx, by);
    } else if (incident && nextAlpha === 1) {
      hiSegments.push(ax, ay, bx, by);
    } else if (incident) {
      animHiSegments.push(ax, ay, bx, by, nextAlpha);
    } else {
      animSegments.push(ax, ay, bx, by, nextAlpha);
    }
  }

  let lastAlpha = -1;
  if (hasNormalOpaque) {
    ctx.globalAlpha = 1;
    lastAlpha = 1;
    ctx.strokeStyle = palette.line;
    ctx.stroke();
  }
  if (dimSegments.length > 0) {
    ctx.globalAlpha = DIM_ALPHA;
    lastAlpha = DIM_ALPHA;
    ctx.strokeStyle = palette.line;
    strokeSegmentBatch(ctx, dimSegments);
  }
  if (animSegments.length > 0) {
    ctx.strokeStyle = palette.line;
    for (let i = 0; i < animSegments.length; i += 5) {
      const alpha = animSegments[i + 4]!;
      if (alpha !== lastAlpha) {
        ctx.globalAlpha = alpha;
        lastAlpha = alpha;
      }
      ctx.beginPath();
      ctx.moveTo(animSegments[i]!, animSegments[i + 1]!);
      ctx.lineTo(animSegments[i + 2]!, animSegments[i + 3]!);
      ctx.stroke();
    }
  }
  if (animHiSegments.length > 0) {
    ctx.strokeStyle = palette.lineHighlight;
    for (let i = 0; i < animHiSegments.length; i += 5) {
      const alpha = animHiSegments[i + 4]!;
      if (alpha !== lastAlpha) {
        ctx.globalAlpha = alpha;
        lastAlpha = alpha;
      }
      ctx.beginPath();
      ctx.moveTo(animHiSegments[i]!, animHiSegments[i + 1]!);
      ctx.lineTo(animHiSegments[i + 2]!, animHiSegments[i + 3]!);
      ctx.stroke();
    }
  }
  if (hiSegments.length > 0) {
    if (lastAlpha !== 1) {
      ctx.globalAlpha = 1;
      lastAlpha = 1;
    }
    ctx.strokeStyle = palette.lineHighlight;
    strokeSegmentBatch(ctx, hiSegments);
  }

  // Nodes
  for (const bucket of opaqueNodesByColor.values()) {
    bucket.length = 0;
  }
  let lastFill = '';
  let selectedX = 0;
  let selectedY = 0;
  let selectedSize = 0;
  let hasSelectedDraw = false;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const isSelected = i === selected;
    const nextFade = lerp(node.fadeAlpha, !hasHighlight || related[i] === 1 ? 1 : DIM_ALPHA);
    if (Math.abs(nextFade - node.fadeAlpha) > ANIMATION_EPSILON) animating = true;
    node.fadeAlpha = nextFade;

    const size = nodeSizes[i]! * nodeScale;
    if (!isSelected && !inViewport(state, node.x, node.y, size + 1)) continue;

    if (isSelected) {
      selectedX = node.x;
      selectedY = node.y;
      selectedSize = size;
      hasSelectedDraw = true;
      continue;
    }

    if (nextFade === 1) {
      let bucket = opaqueNodesByColor.get(node.color);
      if (!bucket) {
        bucket = [];
        opaqueNodesByColor.set(node.color, bucket);
      }
      bucket.push(node.x, node.y, size);
    } else {
      if (nextFade !== lastAlpha) {
        ctx.globalAlpha = nextFade;
        lastAlpha = nextFade;
      }
      if (node.color !== lastFill) {
        ctx.fillStyle = node.color;
        lastFill = node.color;
      }
      ctx.beginPath();
      ctx.arc(node.x, node.y, size, 0, TWO_PI);
      ctx.fill();
    }
  }

  for (const [color, coords] of opaqueNodesByColor) {
    if (coords.length === 0) continue;
    if (lastAlpha !== 1) {
      ctx.globalAlpha = 1;
      lastAlpha = 1;
    }
    if (color !== lastFill) {
      ctx.fillStyle = color;
      lastFill = color;
    }
    ctx.beginPath();
    for (let i = 0; i < coords.length; i += 3) {
      const x = coords[i]!;
      const y = coords[i + 1]!;
      const r = coords[i + 2]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TWO_PI);
    }
    ctx.fill();
  }

  if (hasSelectedDraw) {
    if (lastAlpha !== 1) {
      ctx.globalAlpha = 1;
      lastAlpha = 1;
    }
    if (palette.fillHighlight !== lastFill) {
      ctx.fillStyle = palette.fillHighlight;
      lastFill = palette.fillHighlight;
    }
    ctx.beginPath();
    ctx.arc(selectedX, selectedY, selectedSize, 0, TWO_PI);
    ctx.fill();

    ctx.strokeStyle = palette.circle;
    ctx.lineWidth = Math.max(1, 1 / scale);
    ctx.beginPath();
    ctx.arc(selectedX, selectedY, selectedSize + 2 / scale, 0, TWO_PI);
    ctx.stroke();
  }

  // Labels (priority order + truncation + screen-space collision avoidance)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = palette.text;
  let lastFont = '';
  const order = Array.from({ length: nodes.length }, (_, idx) => idx).sort((a, b) => {
    if (a === selected) return -1;
    if (b === selected) return 1;
    const ra = related[a] ?? 0;
    const rb = related[b] ?? 0;
    if (ra !== rb) return rb - ra;
    return (nodes[b]?.weight ?? 0) - (nodes[a]?.weight ?? 0);
  });
  const placedBoxes: Array<[number, number, number, number]> = [];
  const MAX_IDLE_LABEL_CHARS = 14;
  const EDGE_MARGIN_PX = 8;

  for (let o = 0; o < order.length; o += 1) {
    const i = order[o]!;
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

    const displayText =
      !isSelected && node.label.length > MAX_IDLE_LABEL_CHARS
        ? `${node.label.slice(0, MAX_IDLE_LABEL_CHARS)}…`
        : node.label;

    const font = getLabelFont(fontSize);
    if (font !== lastFont) {
      ctx.font = font;
      lastFont = font;
    }

    const wy = node.y + (worldSize + LABEL_OFFSET_PADDING) * nodeScale + nextMove / scale;
    const screenX = node.x * scale + panX;
    const screenY = wy * scale + panY;
    const screenFontH = fontSize * scale;
    const measuredW =
      (typeof ctx.measureText === 'function' ? ctx.measureText(displayText).width : displayText.length * fontSize * 0.6) *
      scale;
    const boxLeft = screenX - measuredW / 2 - 4;
    const boxRight = screenX + measuredW / 2 + 4;
    const boxTop = screenY - 2;
    const boxBottom = screenY + screenFontH + 3;

    if (!isSelected) {
      if (boxLeft < EDGE_MARGIN_PX || boxRight > width - EDGE_MARGIN_PX || boxTop < 0 || boxBottom > height) {
        continue;
      }
      let collides = false;
      for (let b = 0; b < placedBoxes.length; b += 1) {
        const [l, t, r, bot] = placedBoxes[b]!;
        if (boxLeft < r && boxRight > l && boxTop < bot && boxBottom > t) {
          collides = true;
          break;
        }
      }
      if (collides) continue;
    }
    placedBoxes.push([boxLeft, boxTop, boxRight, boxBottom]);

    if (alpha !== lastAlpha) {
      ctx.globalAlpha = alpha;
      lastAlpha = alpha;
    }
    if (typeof ctx.strokeText === 'function' && palette.halo) {
      ctx.strokeStyle = palette.halo;
      ctx.lineWidth = Math.max(2, 3.5 / scale);
      ctx.lineJoin = 'round';
      ctx.strokeText(displayText, node.x, wy);
    }
    ctx.fillText(displayText, node.x, wy);
  }

  ctx.restore();
  ctx.globalAlpha = 1;
  return animating;
}
