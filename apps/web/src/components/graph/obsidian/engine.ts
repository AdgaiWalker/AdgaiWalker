/**
 * 图谱引擎 —— 单线程 rAF 驱动：数据装载 → 物理步进 → 视口控制 → Canvas 渲染。
 */
import type { GraphNodeKind } from '@walker/shared/graph';
import {
  ALPHA_MIN,
  DRAG_ALPHA,
  OBSIDIAN_ENGINE_SEED,
  ZOOM_BASE,
  type GraphColorKey,
} from './constants';
import { attachGraphPointerController } from './pointer-controller';
import {
  DEFAULT_RENDER_PALETTE,
  clamp,
  renderGraph,
  type RenderLink,
  type RenderNode,
  type RenderPalette,
} from './renderer';
import { ForceSimulation, type SimNode } from './simulation';
import {
  buildEngineScene,
  computeFitViewport,
  hitTestNodes,
  screenToWorldPoint,
  stepViewportZoom,
  type Viewport,
} from './viewport';

export function colorKeyForKind(kind: GraphNodeKind): GraphColorKey {
  if (kind === 'tag') return 'fillTag';
  if (kind === 'ghost') return 'fillUnresolved';
  if (kind === 'attachment') return 'fillAttachment';
  return 'fill';
}

export type EngineOptions = {
  seed?: number;
  palette?: RenderPalette;
  onActivate?: (id: string) => void;
  onContext?: (id: string, cssX: number, cssY: number) => void;
};

export class GraphEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly seed: number;
  private palette: RenderPalette;
  private readonly onActivate?: (id: string) => void;
  private readonly onContext?: (id: string, cssX: number, cssY: number) => void;

  private sim: ForceSimulation | null = null;
  private simNodes: SimNode[] = [];
  private ids: string[] = [];
  private kinds: GraphNodeKind[] = [];
  private nodeSizes: number[] = [];
  private renderNodes: RenderNode[] = [];
  private renderLinks: RenderLink[] = [];
  private readonly lastPositions = new Map<string, { x: number; y: number }>();
  private relatedFlags = new Uint8Array(0);
  private adjacency: number[][] = [];

  private viewport: Viewport = { scale: 1, targetScale: 1, panX: 0, panY: 0 };
  private hasViewport = false;
  private zoomAnchor = { x: 0, y: 0 };
  private usesViewportCenter = false;
  private selected = -1;
  private raf: number | null = null;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;
  private readonly pointer: ReturnType<typeof attachGraphPointerController>;

  constructor(private readonly container: HTMLElement, canvas: HTMLCanvasElement, options: EngineOptions = {}) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('graph: 2d context unavailable');
    this.ctx = ctx;
    this.seed = options.seed ?? OBSIDIAN_ENGINE_SEED;
    this.palette = options.palette ?? DEFAULT_RENDER_PALETTE;
    this.onActivate = options.onActivate;
    this.onContext = options.onContext;

    this.pointer = attachGraphPointerController(canvas, {
      hitTest: (x, y) => hitTestNodes(this.renderNodes, this.nodeSizes, this.viewport, x, y, window.devicePixelRatio || 1),
      screenToWorld: (x, y) => screenToWorldPoint(this.viewport, x, y),
      nodeIdAt: (index) => (index >= 0 ? (this.ids[index] ?? null) : null),
      getPan: () => ({ panX: this.viewport.panX, panY: this.viewport.panY }),
      setPan: (panX, panY) => { this.viewport.panX = panX; this.viewport.panY = panY; },
      moveNode: (index, x, y) => {
        const rn = this.renderNodes[index];
        const sn = this.simNodes[index];
        if (rn) { rn.x = x; rn.y = y; }
        if (sn && this.sim) {
          sn.fx = x; sn.fy = y;
          if (this.sim.alpha < DRAG_ALPHA) this.sim.alpha = DRAG_ALPHA;
          this.sim.alphaTarget = DRAG_ALPHA;
        }
      },
      releaseNode: (index) => {
        const sn = this.simNodes[index];
        if (sn && this.sim) { sn.fx = null; sn.fy = null; this.sim.alphaTarget = 0; }
      },
      onWheelZoom: (delta, offsetCssX, offsetCssY) => {
        this.viewport.targetScale *= Math.pow(ZOOM_BASE, -delta / 120);
        const dpr = window.devicePixelRatio || 1;
        this.usesViewportCenter = this.viewport.targetScale < this.viewport.scale;
        this.zoomAnchor = this.usesViewportCenter ? { x: 0, y: 0 } : { x: offsetCssX * dpr, y: offsetCssY * dpr };
        this.requestRender();
      },
      onContext: this.onContext,
      onActivate: this.onActivate,
      onSelectionChanged: (active) => this.updateRelated(active),
      requestRender: () => this.requestRender(),
    });

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(container);
    }
  }

  setData(data: { nodes: Array<{ id: string; label: string; kind: GraphNodeKind }>; links: Array<[string, string]> }): void {
    const scene = buildEngineScene({
      nodes: data.nodes,
      links: data.links,
      colorKeyForKind,
      lastPositions: this.lastPositions,
      seed: this.seed,
      palette: this.palette,
    });
    this.ids = scene.ids;
    this.kinds = data.nodes.map((node) => node.kind);
    this.adjacency = scene.adjacency;
    this.nodeSizes = scene.nodeSizes;
    this.renderNodes = scene.renderNodes;
    this.renderLinks = scene.renderLinks;
    this.simNodes = scene.simNodes;

    if (!this.sim) this.sim = new ForceSimulation(scene.simNodes, scene.simLinks, this.seed);
    else this.sim.setData(scene.simNodes, scene.simLinks);
    if (this.sim.alpha < DRAG_ALPHA) this.sim.alpha = DRAG_ALPHA;

    const fitted = this.canvas.width > 1 && this.canvas.height > 1
      ? computeFitViewport(this.renderNodes, this.nodeSizes, this.canvas.width, this.canvas.height)
      : null;
    if (fitted) {
      this.viewport = { scale: fitted.scale, targetScale: fitted.scale, panX: fitted.panX, panY: fitted.panY };
      this.hasViewport = true;
    }
    this.pointer.reset();
    this.updateRelated(this.pointer.activeIndex());
    this.requestRender();
  }

  setPalette(palette: RenderPalette): void {
    this.palette = palette;
    for (let i = 0; i < this.renderNodes.length; i += 1) {
      this.renderNodes[i]!.color = palette[colorKeyForKind(this.kinds[i] ?? 'note')];
    }
    this.requestRender();
  }

  destroy(): void {
    this.disposed = true;
    this.pointer.unbind();
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.resizeObserver?.disconnect();
  }

  private updateRelated(active: number): void {
    this.selected = active;
    this.relatedFlags = new Uint8Array(this.ids.length);
    if (active < 0) { this.relatedFlags.fill(1); return; }
    this.relatedFlags[active] = 1;
    for (const neighbour of this.adjacency[active] ?? []) this.relatedFlags[neighbour] = 1;
  }

  private resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    const prevW = this.canvas.width || width;
    const prevH = this.canvas.height || height;
    this.canvas.width = width;
    this.canvas.height = height;
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;

    if (!this.hasViewport) {
      const fitted = width > 1 && height > 1
        ? computeFitViewport(this.renderNodes, this.nodeSizes, width, height)
        : null;
      if (fitted) {
        this.viewport = { scale: fitted.scale, targetScale: fitted.scale, panX: fitted.panX, panY: fitted.panY };
        this.hasViewport = true;
      } else {
        this.viewport.panX = width / 2;
        this.viewport.panY = height / 2;
        this.viewport.scale = clamp(0.25 * dpr, 0.25, 1);
        this.viewport.targetScale = this.viewport.scale;
      }
    } else {
      this.viewport.panX += (width - prevW) / 2;
      this.viewport.panY += (height - prevH) / 2;
    }
    this.requestRender();
  }

  private requestRender(): void {
    if (this.disposed || this.raf !== null) return;
    this.raf = requestAnimationFrame(() => this.frame());
  }

  private frame(): void {
    this.raf = null;
    if (this.disposed) return;

    let simActive = false;
    if (this.sim && this.sim.alpha > ALPHA_MIN) {
      this.sim.tick();
      simActive = this.sim.alpha > ALPHA_MIN;
      for (let i = 0; i < this.simNodes.length; i += 1) {
        const sn = this.simNodes[i]!;
        const rn = this.renderNodes[i];
        if (rn) { rn.x = sn.x; rn.y = sn.y; }
        this.lastPositions.set(sn.id, { x: sn.x, y: sn.y });
      }
    }

    stepViewportZoom(this.viewport, this.canvas.width, this.canvas.height, this.zoomAnchor, this.usesViewportCenter);
    const animating = renderGraph(this.ctx, this.canvas.width, this.canvas.height, {
      nodes: this.renderNodes,
      links: this.renderLinks,
      selected: this.selected,
      related: this.relatedFlags,
      scale: this.viewport.scale,
      panX: this.viewport.panX,
      panY: this.viewport.panY,
      palette: this.palette,
      nodeSizes: this.nodeSizes,
      width: this.canvas.width,
      height: this.canvas.height,
    });
    const zoomSettling = Math.abs(this.viewport.targetScale / this.viewport.scale - 1) >= 0.01;
    if (simActive || animating || zoomSettling) this.requestRender();
  }
}
