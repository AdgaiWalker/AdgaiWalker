import {
  APP_ZOOM_MAX,
  APP_ZOOM_MIN,
  COLLIDE_RADIUS,
  FIT_PADDING_RATIO,
  HIT_PADDING,
  NODE_SIZE_MULTIPLIER,
  OBSIDIAN_ENGINE_SEED,
  ZOOM_LERP,
  type GraphColorKey,
} from './constants';
import { createRandom, type SimNode } from './simulation';
import { clamp, nodeSizeFor, type RenderLink, type RenderNode, type RenderPalette } from './renderer';

export type Viewport = { scale: number; targetScale: number; panX: number; panY: number };

export function screenToWorldPoint(vp: Viewport, x: number, y: number): { x: number; y: number } {
  return { x: (x - vp.panX) / vp.scale, y: (y - vp.panY) / vp.scale };
}

export function hitTestNodes(
  nodes: readonly RenderNode[],
  nodeSizes: readonly number[],
  vp: Viewport,
  cssX: number,
  cssY: number,
  dpr: number,
): number {
  const world = screenToWorldPoint(vp, cssX * dpr, cssY * dpr);
  const nodeScale = Math.sqrt(1 / vp.scale);
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const dx = node.x - world.x;
    const dy = node.y - world.y;
    const r = nodeSizes[i]! * nodeScale + HIT_PADDING / vp.scale;
    const dist = dx * dx + dy * dy;
    if (dist <= r * r && dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return best;
}

export function stepViewportZoom(
  vp: Viewport,
  canvasWidth: number,
  canvasHeight: number,
  zoomAnchor: { x: number; y: number },
  usesViewportCenter: boolean,
): void {
  vp.targetScale = clamp(vp.targetScale, APP_ZOOM_MIN, APP_ZOOM_MAX);
  const from = vp.scale;
  const to = vp.targetScale;
  const ratio = from > to ? from / to : to / from;
  if (ratio - 1 >= 0.001) {
    const ax = usesViewportCenter ? canvasWidth / 2 : zoomAnchor.x;
    const ay = usesViewportCenter ? canvasHeight / 2 : zoomAnchor.y;
    const wx = (ax - vp.panX) / from;
    const wy = (ay - vp.panY) / from;
    vp.scale = ratio - 1 < 0.01 ? to : from * (1 - ZOOM_LERP) + to * ZOOM_LERP;
    vp.panX = ax - wx * vp.scale;
    vp.panY = ay - wy * vp.scale;
  }
}

export function computeFitViewport(
  nodes: readonly RenderNode[],
  sizes: readonly number[],
  canvasWidth: number,
  canvasHeight: number,
): { scale: number; panX: number; panY: number } | null {
  if (nodes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const r = sizes[i] ?? 0;
    if (node.x - r < minX) minX = node.x - r;
    if (node.y - r < minY) minY = node.y - r;
    if (node.x + r > maxX) maxX = node.x + r;
    if (node.y + r > maxY) maxY = node.y + r;
  }
  if (!Number.isFinite(minX)) return null;
  const w = Math.max(1, canvasWidth);
  const h = Math.max(1, canvasHeight);
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const padX = Math.max(120, spanX * 0.16);
  const padY = Math.max(90, spanY * 0.16);
  const scale = clamp(
    Math.min(w / ((spanX + padX * 2) * FIT_PADDING_RATIO), h / ((spanY + padY * 2) * FIT_PADDING_RATIO)),
    APP_ZOOM_MIN,
    APP_ZOOM_MAX,
  );
  return { scale, panX: w / 2 - ((minX + maxX) / 2) * scale, panY: h / 2 - ((minY + maxY) / 2) * scale };
}

export function seedPositions(
  ids: readonly string[],
  adjacency: readonly number[][],
  seed = OBSIDIAN_ENGINE_SEED,
  known?: ReadonlyArray<{ x: number; y: number } | undefined>,
): Array<{ x: number; y: number }> {
  const random = createRandom(seed);
  const count = ids.length;
  const area = count * COLLIDE_RADIUS * COLLIDE_RADIUS;
  const annulusWidth = Math.sqrt(area / Math.PI);
  const jitter = Math.sqrt(area);
  const positions: Array<{ x: number; y: number }> = new Array(count);

  for (let i = 0; i < count; i += 1) {
    const existing = known?.[i];
    if (existing) {
      positions[i] = { x: existing.x, y: existing.y };
      continue;
    }
    let sumX = 0, sumY = 0, found = 0;
    for (const neighbour of adjacency[i] ?? []) {
      const other = positions[neighbour];
      if (other) { sumX += other.x; sumY += other.y; found += 1; }
    }
    if (found > 0) {
      positions[i] = { x: sumX / found + (random() - 0.5) * jitter, y: sumY / found + (random() - 0.5) * jitter };
    } else {
      const angle = random() * Math.PI * 2;
      const radius = Math.sqrt(random()) * annulusWidth;
      positions[i] = { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
    }
  }
  return positions;
}

export function buildEngineScene<Kind extends string>(options: {
  nodes: ReadonlyArray<{ id: string; label: string; kind: Kind }>;
  links: ReadonlyArray<[string, string]>;
  colorKeyForKind: (kind: Kind) => GraphColorKey;
  lastPositions: Map<string, { x: number; y: number }>;
  seed: number;
  palette: RenderPalette;
}) {
  const ids: string[] = [];
  const indexById = new Map<string, number>();
  const adjacency: number[][] = [];
  for (const node of options.nodes) {
    indexById.set(node.id, ids.length);
    ids.push(node.id);
    adjacency.push([]);
  }

  const reverse = new Set<string>();
  for (const [sId, tId] of options.links) {
    const s = indexById.get(sId);
    const t = indexById.get(tId);
    if (s === undefined || t === undefined) continue;
    reverse.add(`${t}\u0000${s}`);
    adjacency[s]!.push(t);
    adjacency[t]!.push(s);
  }

  const nodeSizes = ids.map((_, i) => nodeSizeFor(new Set(adjacency[i]).size, NODE_SIZE_MULTIPLIER));
  const positions = seedPositions(ids, adjacency, options.seed, ids.map((id) => options.lastPositions.get(id)));
  options.lastPositions.clear();
  for (let i = 0; i < ids.length; i += 1) options.lastPositions.set(ids[i]!, positions[i]!);

  const renderNodes: RenderNode[] = options.nodes.map((node, i) => ({
    x: positions[i]!.x,
    y: positions[i]!.y,
    weight: new Set(adjacency[i]).size,
    color: options.palette[options.colorKeyForKind(node.kind)],
    label: node.label,
    fadeAlpha: 1,
    moveText: 0,
  }));

  const simNodes: SimNode[] = ids.map((id, i) => ({
    id,
    x: positions[i]!.x,
    y: positions[i]!.y,
    vx: 0,
    vy: 0,
    fx: null,
    fy: null,
    index: i,
  }));

  const renderLinks: RenderLink[] = [];
  const simLinks: Array<[SimNode, SimNode]> = [];
  for (const [sId, tId] of options.links) {
    const s = indexById.get(sId);
    const t = indexById.get(tId);
    if (s === undefined || t === undefined) continue;
    simLinks.push([simNodes[s]!, simNodes[t]!]);
    if (s !== t) {
      const suppressed = reverse.has(`${s}\u0000${t}`) && ids[s]! < ids[t]!;
      renderLinks.push({ source: s, target: t, suppressed, alpha: 1 });
    }
  }

  return { ids, indexById, adjacency, nodeSizes, renderNodes, renderLinks, simNodes, simLinks };
}
