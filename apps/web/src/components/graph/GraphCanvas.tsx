/**
 * 图谱画布 —— 托管 Obsidian 引擎与节点右键菜单。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GraphEdge, GraphNode } from '@walker/shared/graph';
import { GraphEngine } from './obsidian/engine';
import { DEFAULT_RENDER_PALETTE, type RenderPalette } from './obsidian/renderer';
import type { GraphColorKey } from './obsidian/constants';
import { dualEntry } from '../../shared/dual-entry';
import { trackJourneyAct } from '../../shared/journey-probe';
import { nodeHref, nodeLabel } from './graph-view-model';

type Props = {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  seed: number;
  height?: number;
  onActivate: (node: GraphNode) => void;
  onIsolate?: (node: GraphNode) => void;
  onFilterFrom?: (node: GraphNode) => void;
};

const PALETTE_VARS: Record<GraphColorKey, string> = {
  fill: '--graph-node',
  fillFocused: '--graph-node-focused',
  fillTag: '--graph-node-tag',
  fillAttachment: '--graph-node-attachment',
  fillUnresolved: '--graph-node-unresolved',
  line: '--graph-line',
  lineHighlight: '--graph-line-highlight',
  fillHighlight: '--graph-fill-highlight',
  arrow: '--graph-arrow',
  text: '--graph-text',
  circle: '--graph-circle',
  halo: '--ground',
};

function readPalette(element: HTMLElement): RenderPalette {
  const styles = getComputedStyle(element);
  const palette = {} as RenderPalette;
  for (const [key, cssVar] of Object.entries(PALETTE_VARS) as Array<[GraphColorKey, string]>) {
    palette[key] = styles.getPropertyValue(cssVar).trim() || DEFAULT_RENDER_PALETTE[key];
  }
  return palette;
}

export function GraphCanvas({ nodes, edges, seed, height = 560, onActivate, onIsolate, onFilterFrom }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GraphEngine | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: GraphNode } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    const onBlur = () => setMenu(null);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [menu]);
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const latestNodeById = useRef(nodeById);
  latestNodeById.current = nodeById;
  const latestOnActivate = useRef(onActivate);
  latestOnActivate.current = onActivate;

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const engine = new GraphEngine(container, canvas, {
      seed,
      palette: readPalette(container),
      onActivate: (id) => {
        const node = latestNodeById.current.get(id);
        if (node) {
          trackJourneyAct('graph_node', {
            surface: 'graph',
            target: nodeHref(node, dualEntry.browse.path) ?? undefined,
            label: nodeLabel(node),
          });
          latestOnActivate.current(node);
        }
      },
      onContext: (id, cssX, cssY) => {
        const node = latestNodeById.current.get(id);
        if (node) setMenu({ x: cssX, y: cssY, node });
      },
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [seed]);

  useEffect(() => {
    engineRef.current?.setData({
      nodes: nodes.map((node) => ({ id: node.id, label: nodeLabel(node), kind: node.kind })),
      links: edges.map((edge) => [edge.source, edge.target]),
    });
  }, [nodes, edges]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    engineRef.current?.setPalette(readPalette(container));
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => engineRef.current?.setPalette(readPalette(container)));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => observer.disconnect();
  }, []);

  const menuHref = menu ? nodeHref(menu.node, dualEntry.browse.path) : null;
  const copyText = menu ? (menuHref ?? nodeLabel(menu.node)) : '';

  return (
    <div className="graph-canvas-wrap surface-l2">
      <div ref={containerRef} className="graph-canvas" style={{ height }}>
        <canvas ref={canvasRef} aria-hidden />
      </div>

      {menu ? (
        <div ref={menuRef} className="graph-menu" style={{ left: menu.x, top: menu.y }} role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              trackJourneyAct('graph_node', {
                surface: 'graph',
                target: menuHref ?? undefined,
                label: nodeLabel(menu.node),
              });
              onActivate(menu.node);
            }}
          >
            打开
          </button>
          {menuHref ? (
            <a role="menuitem" href={menuHref} target="_blank" rel="noreferrer">在新标签打开</a>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              const target = menuHref ? `${window.location.origin}${menuHref}` : copyText;
              void navigator.clipboard?.writeText(target);
              trackJourneyAct('copy', {
                surface: 'graph',
                target: menuHref ?? undefined,
                label: nodeLabel(menu.node),
              });
            }}
          >
            复制链接
          </button>
          <button type="button" role="menuitem" onClick={() => { setMenu(null); onIsolate?.(menu.node); }}>
            只看它的局部图
          </button>
          <button type="button" role="menuitem" onClick={() => { setMenu(null); onFilterFrom?.(menu.node); }}>
            以它为起点筛选
          </button>
          <button type="button" role="menuitem" onClick={() => setMenu(null)}>关闭</button>
        </div>
      ) : null}
    </div>
  );
}
