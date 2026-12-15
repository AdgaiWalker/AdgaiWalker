/**
 * 引擎测试 —— 断言 Obsidian 物理常数、连线/斥力/碰撞数学与指针交互状态机。
 */
import { describe, expect, it, vi } from 'vitest';
import { ALPHA_DECAY, VELOCITY_DECAY } from './constants';
import { attachGraphPointerController } from './pointer-controller';
import { DEFAULT_RENDER_PALETTE, nodeSizeFor, renderGraph, textAlphaFor, type RenderState } from './renderer';
import { ForceSimulation, type SimNode } from './simulation';
import { seedPositions } from './viewport';

const mk = (id: string, x: number, y: number, index = 0): SimNode => ({
  id, x, y, vx: 0, vy: 0, fx: null, fy: null, index,
});

describe('render formulas', () => {
  it('textAlpha 与 nodeSize 对齐 Obsidian 公式', () => {
    expect(textAlphaFor(1, 0)).toBe(1);
    expect(textAlphaFor(0.5, 0)).toBe(0);
    expect(textAlphaFor(0.25, -2)).toBe(1);
    expect(nodeSizeFor(0, 1)).toBe(8);
    expect(nodeSizeFor(8, 1)).toBeCloseTo(9, 10);
    expect(nodeSizeFor(100, 1)).toBe(30);
    expect(nodeSizeFor(8, 2)).toBeCloseTo(18, 10);
  });

  it('renderGraph batches steady-state normal links into a single stroke call and caches fonts', () => {
    const strokeCalls: number[] = [];
    let currentMoveTo = 0;
    const fontAssignments: string[] = [];
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(() => { currentMoveTo = 0; }),
      moveTo: vi.fn(() => { currentMoveTo += 1; }),
      lineTo: vi.fn(),
      stroke: vi.fn(() => { strokeCalls.push(currentMoveTo); }),
      arc: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      set font(value: string) { fontAssignments.push(value); },
      get font() { return fontAssignments[fontAssignments.length - 1] ?? ''; },
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      textAlign: 'center',
      textBaseline: 'top',
    } as unknown as CanvasRenderingContext2D;

    const nodes = Array.from({ length: 10 }, (_, i) => ({
      x: i * 10,
      y: (i % 3) * 10,
      weight: 1,
      color: '#888',
      label: `n${i}`,
      fadeAlpha: 1,
      moveText: 0,
    }));
    const links = Array.from({ length: 15 }, (_, i) => ({
      source: i % 10,
      target: (i + 1) % 10,
      suppressed: false,
      alpha: 1,
    }));
    const state: RenderState = {
      nodes,
      links,
      selected: -1,
      related: new Uint8Array(10).fill(1),
      scale: 1,
      panX: 200,
      panY: 200,
      palette: DEFAULT_RENDER_PALETTE,
      nodeSizes: Array(10).fill(8),
      width: 800,
      height: 600,
    };

    const animating = renderGraph(ctx, 800, 600, state);
    expect(animating).toBe(false);
    expect(strokeCalls).toEqual([15]);
    expect(fontAssignments).toHaveLength(1);
  });

  it('图谱标签：未选中长标题截断为 14 字、重叠标签按权重碰撞避让、越界标签隐藏，选中态显示全文并绘制纸底描边', () => {
    const drawn: string[] = [];
    const stroked: string[] = [];
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 12 }),
      strokeText: vi.fn((text: string) => { stroked.push(text); }),
      fillText: vi.fn((text: string) => { drawn.push(text); }),
      font: '',
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      textAlign: 'center',
      textBaseline: 'top',
    } as unknown as CanvasRenderingContext2D;

    const longTitle = '生产关系视角下的人机协作信息生产长标题';
    const nodes = [
      // 0: 高权重居中长标题（应被截断为 14 字 + …）
      { x: 0, y: 0, weight: 10, color: '#111', label: longTitle, fadeAlpha: 1, moveText: 0 },
      // 1: 与节点 0 几乎重合的低权重节点（应被碰撞避让裁掉）
      { x: 4, y: 2, weight: 1, color: '#111', label: '被重叠遮挡的节点', fadeAlpha: 1, moveText: 0 },
      // 2: 贴近画布左边界（screenX = 5，标签向左越界应隐藏）
      { x: -395, y: 0, weight: 5, color: '#111', label: '左边界越界节点', fadeAlpha: 1, moveText: 0 },
    ];
    const baseState: RenderState = {
      nodes,
      links: [],
      selected: -1,
      related: new Uint8Array(3).fill(1),
      scale: 1,
      panX: 400,
      panY: 300,
      palette: DEFAULT_RENDER_PALETTE,
      nodeSizes: [10, 8, 8],
      width: 800,
      height: 600,
    };

    renderGraph(ctx, 800, 600, baseState);
    expect(drawn).toEqual([`${longTitle.slice(0, 14)}…`]);
    expect(stroked).toEqual([`${longTitle.slice(0, 14)}…`]);

    // 选中节点 0 后应展示完整标题
    drawn.length = 0;
    renderGraph(ctx, 800, 600, { ...baseState, selected: 0 });
    expect(drawn).toContain(longTitle);
  });
});

describe('ForceSimulation 单线程物理步进', () => {
  it('alpha 衰减、velocityDecay 积分与 fx/fy 钉住语义正确', () => {
    const a = mk('a', 0, 0, 0);
    a.vx = 10;
    const pinned = mk('b', 0, 0, 1);
    pinned.vx = 50;
    pinned.fx = 42;
    pinned.fy = -7;

    const sim = new ForceSimulation([a, pinned], [], 1);
    sim.tick();
    expect(sim.alpha).toBeCloseTo(1 - ALPHA_DECAY, 12);
    expect(pinned.x).toBe(42);
    expect(pinned.vx).toBe(0);
    expect(pinned.y).toBe(-7);
    expect(pinned.vy).toBe(0);

    // 单节点斥力/速度衰减
    const solo = mk('solo', 0, 0, 0);
    solo.vx = 10;
    const s2 = new ForceSimulation([solo], [], 1);
    s2.tick();
    expect(solo.vx).toBeCloseTo(10 * VELOCITY_DECAY, 10);
    expect(solo.x).toBeCloseTo(10 * VELOCITY_DECAY, 10);
  });

  it('setData 正确绑定 links 并在 tick 中施加连线吸引力（修复空 links 闭包）', () => {
    const a = mk('a', 0, 0, 0);
    const b = mk('b', 500, 0, 1);
    const sim = new ForceSimulation([a, b], [], 1);
    sim.setData([a, b], [[a, b]]);
    expect(sim.links).toHaveLength(1);
    sim.tick();
    expect(a.vx).toBeGreaterThan(0);
    expect(b.vx).toBeLessThan(0);
  });

  it('距离过近时排斥力将两点推开', () => {
    const a = mk('a', 0, 0, 0);
    const b = mk('b', 10, 0, 1);
    const sim = new ForceSimulation([a, b], [], 1);
    sim.tick();
    expect(a.vx).toBeLessThan(0);
    expect(b.vx).toBeGreaterThan(0);
  });
});

describe('seedPositions 初始布点', () => {
  it('同种子同输入产出同坐标，且有已知邻居时围绕均值分布', () => {
    const adj = [[1], [0], []];
    expect(seedPositions(['a', 'b', 'c'], adj, 7)).toEqual(seedPositions(['a', 'b', 'c'], adj, 7));

    const positions = seedPositions(['a', 'b'], [[], [0]], 3, [{ x: 1000, y: -500 }, undefined]);
    expect(positions[0]).toEqual({ x: 1000, y: -500 });
    expect(Math.abs(positions[1]!.x - 1000)).toBeLessThanOrEqual(60);
    expect(Math.abs(positions[1]!.y + 500)).toBeLessThanOrEqual(60);

    const single = seedPositions(['only'], [[]], 5);
    expect(Math.hypot(single[0]!.x, single[0]!.y)).toBeLessThanOrEqual(Math.sqrt(3600 / Math.PI) + 1e-9);
  });
});

describe('attachGraphPointerController（状态重置与越界防御）', () => {
  it('调用 reset() 后清空拖拽/悬停索引，后续 pointermove 不会按过期下标写入节点坐标', () => {
    const listeners = new Map<string, EventListener>();
    const moveNode = vi.fn();
    const releaseNode = vi.fn();
    const fakeCanvas = {
      classList: { add: vi.fn(), remove: vi.fn() },
      style: { cursor: '' },
      addEventListener: vi.fn((type: string, fn: EventListener) => { listeners.set(type, fn); }),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    let nodeCount = 3;
    const controller = attachGraphPointerController(fakeCanvas, {
      hitTest: () => 2,
      screenToWorld: (x, y) => ({ x, y }),
      nodeIdAt: (i) => (i >= 0 && i < nodeCount ? `node:${i}` : null),
      getPan: () => ({ panX: 0, panY: 0 }),
      setPan: vi.fn(),
      moveNode,
      releaseNode,
      onWheelZoom: vi.fn(),
      onSelectionChanged: vi.fn(),
      requestRender: vi.fn(),
    });

    listeners.get('pointerdown')?.({ offsetX: 10, offsetY: 10, clientX: 10, clientY: 10, pointerId: 1 } as unknown as Event);
    expect(controller.activeIndex()).toBe(2);
    expect(moveNode).toHaveBeenCalledTimes(1);

    nodeCount = 1;
    controller.reset();
    expect(controller.activeIndex()).toBe(-1);

    listeners.get('pointermove')?.({ offsetX: 50, offsetY: 60, clientX: 50, clientY: 60, pointerType: 'mouse' } as unknown as Event);
    expect(moveNode).toHaveBeenCalledTimes(1);
    controller.unbind();
  });
});
