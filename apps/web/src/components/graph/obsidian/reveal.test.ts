/**
 * Animate（生长动画）时序单测。
 *
 * 这些断言曾经只能靠肉眼看画布，而画布看不出「每帧 setState 触发重启模拟」这类缺陷；
 * 时序抽成纯函数后，淡入曲线、错峰带宽与总时长上界都能被锁住。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RENDER_PALETTE,
  REVEAL_FADE_MS,
  REVEAL_STAGGER_MAX_MS,
  REVEAL_STAGGER_MIN_MS,
  REVEAL_TOTAL_BUDGET_MS,
  renderGraph,
  revealFactor,
  revealStaggerFor,
  type RenderReveal,
  type RenderState,
} from './renderer';

const START = 1000;

const timeline = (delayMs: number[], fadeMs = REVEAL_FADE_MS): RenderReveal => ({
  startAt: START,
  delayMs: Float64Array.from(delayMs),
  fadeMs,
  totalMs: Math.max(...delayMs, 0) + fadeMs,
});

describe('Animate 时间轴', () => {
  it('没有时间轴时一切按已完成处理', () => {
    expect(revealFactor(0, null, 0)).toBe(1);
  });

  it('延迟未到时不可见，延迟 + 淡入走完即完全可见', () => {
    const reveal = timeline([0, 200]);
    expect(revealFactor(START, reveal, 1)).toBe(0);
    expect(revealFactor(START + 199, reveal, 1)).toBe(0);
    expect(revealFactor(START + 200, reveal, 1)).toBe(0);
    expect(revealFactor(START + 200 + REVEAL_FADE_MS, reveal, 1)).toBe(1);
  });

  it('是强 ease-out：前 1/4 时间就走完过半进度', () => {
    const reveal = timeline([0]);
    expect(revealFactor(START + REVEAL_FADE_MS / 4, reveal, 0)).toBeGreaterThan(0.5);
  });

  it('进度单调不减，且必然收敛到 1', () => {
    const reveal = timeline([0]);
    let previous = -1;
    for (let t = 0; t <= REVEAL_FADE_MS; t += 10) {
      const value = revealFactor(START + t, reveal, 0);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
    expect(previous).toBe(1);
  });

  it('不在顺序里的节点从 0 时刻起就开始淡入（延迟按 0 处理）', () => {
    const reveal = timeline([0]);
    expect(revealFactor(START, reveal, 42)).toBe(0);
    expect(revealFactor(START + REVEAL_FADE_MS, reveal, 42)).toBe(1);
  });

  it('淡入时长为 0 时立即完成（减弱动效路径）', () => {
    const reveal = timeline([0, 0], 0);
    expect(revealFactor(START, reveal, 1)).toBe(1);
  });
});

describe('错峰间隔取值', () => {
  it('小规模时间隔落在 30–80ms 感知带内', () => {
    for (const count of [2, 10, 28, 93]) {
      const stagger = revealStaggerFor(count, false);
      expect(stagger).toBeGreaterThanOrEqual(REVEAL_STAGGER_MIN_MS);
      expect(stagger).toBeLessThanOrEqual(REVEAL_STAGGER_MAX_MS);
    }
  });

  it('任何规模下总时长都不超过预算 + 一个淡入（427 个节点曾拖到 13 秒）', () => {
    for (const count of [2, 10, 28, 93, 400, 427, 4000]) {
      const total = (count - 1) * revealStaggerFor(count, false) + REVEAL_FADE_MS;
      expect(total).toBeLessThanOrEqual(REVEAL_TOTAL_BUDGET_MS + REVEAL_FADE_MS);
    }
  });

  it('规模超出预算可容纳时压小间隔，而不是拖长总时长（总时长优先）', () => {
    const stagger = revealStaggerFor(427, false);
    expect(stagger).toBeLessThan(REVEAL_STAGGER_MIN_MS);
    expect(stagger).toBeGreaterThan(0);
    // 代码图谱 427 个节点：约 7ms 一道波，总时长与内容图谱同量级
    expect(stagger).toBeCloseTo(3000 / 426, 5);
  });

  it('减弱动效时去掉逐个出现的运动', () => {
    expect(revealStaggerFor(93, true)).toBe(0);
    expect(revealStaggerFor(1, false)).toBe(0);
  });
});

describe('renderGraph 与 reveal 时序同步', () => {
  it('两端节点在当帧进入淡入窗口时，同一帧立即绘制连线不滞后一帧', () => {
    const stroke = vi.fn();
    const fakeCtx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke,
      closePath: vi.fn(),
      fill: vi.fn(),
      arc: vi.fn(),
      fillText: vi.fn(),
      restore: vi.fn(),
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      textAlign: 'center',
      textBaseline: 'top',
      font: '',
    } as unknown as CanvasRenderingContext2D;

    const reveal = timeline([0, 50]);
    const state: RenderState = {
      nodes: [
        { x: 0, y: 0, weight: 1, color: '#111', label: '', fadeAlpha: 1, reveal: 0, moveText: 0 },
        { x: 100, y: 0, weight: 1, color: '#111', label: '', fadeAlpha: 1, reveal: 0, moveText: 0 },
      ],
      links: [{ source: 0, target: 1, suppressed: false, alpha: 1, arrowAlpha: 0 }],
      selected: -1,
      related: new Uint8Array([1, 1]),
      scale: 1,
      panX: 200,
      panY: 200,
      palette: DEFAULT_RENDER_PALETTE,
      textFadeMultiplier: 0,
      lineSizeMultiplier: 1,
      showArrow: false,
      nodeSizes: [10, 10],
      width: 400,
      height: 400,
      now: START + 100,
      reveal,
    };

    const result = renderGraph(fakeCtx, 400, 400, state);
    expect(state.nodes[0]!.reveal).toBeGreaterThan(0);
    expect(state.nodes[1]!.reveal).toBeGreaterThan(0);
    expect(stroke).toHaveBeenCalledTimes(1);
    expect(result.animating).toBe(true);
  });
});
