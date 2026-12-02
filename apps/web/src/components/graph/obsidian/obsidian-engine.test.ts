/**
 * 引擎测试 —— 断言 Obsidian 物理常数、连线/斥力/碰撞数学与指针交互状态机。
 */
import { describe, expect, it, vi } from 'vitest';
import { ALPHA_DECAY, VELOCITY_DECAY } from './constants';
import { attachGraphPointerController } from './pointer-controller';
import { nodeSizeFor, textAlphaFor } from './renderer';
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
