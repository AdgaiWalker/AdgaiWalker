/**
 * 图谱 Animate（生长动画）时间轴与缓动求值（纯函数，无 DOM）。
 */

/**
 * Animate（生长动画）的时间轴。
 * 引擎持有 `startAt`，渲染器只做无状态求值——**时钟不进 React**，
 * 否则每帧 setState 会让 `setData` 每秒重跑 60 次并重启模拟。
 */
export type RenderReveal = {
  /** performance.now() 起点 */
  startAt: number;
  /** 每个节点下标的延迟（毫秒）；未参与的为 0（立即出现） */
  delayMs: Float64Array;
  /** 单节点淡入时长 */
  fadeMs: number;
  /** 全部完成所需时间（毫秒，相对 startAt） */
  totalMs: number;
};

/**
 * Animate 的时序（**非应用派生值**）：应用只暴露「播放生长动画」一个布尔，
 * 时序未公开，故这里按动效规范取值——
 * - 单节点淡入 280ms：UI 动画的 200–300ms 区间
 * - 逐个出现的间隔 30–80ms（规范给的 stagger 带）**在小规模内**成立
 * - 总时长 3s 是**硬预算**：规模大到保住 30ms 下限会拖出十几秒时，间隔继续压小
 * - 减弱动效：保留淡入（帮助理解），去掉逐个出现的运动
 */
export const REVEAL_FADE_MS = 280;
export const REVEAL_FADE_REDUCED_MS = 200;
export const REVEAL_STAGGER_MIN_MS = 30;
export const REVEAL_STAGGER_MAX_MS = 80;
export const REVEAL_TOTAL_BUDGET_MS = 3000;
/** 淡入起点尺寸比例。**不从 0 开始**——物体不会从虚无中出现 */
export const REVEAL_MIN_SCALE = 0.94;

/**
 * 按节点数反推错峰间隔：**总时长优先**。
 *
 * 先用总预算除，再夹到 30–80ms 的感知带内（小规模时它是主角）；
 * 一旦「保住 30ms 下限」会让总时长超出预算，就**不再守住下限** ——
 * 427 个节点按 7ms 是一道 3.3 秒长起来的波，按 30ms 则是 13 秒的等待，
 * 后者已经不是「演示结构怎么长起来的」，而是让人等。
 * 于是「总时长 ≤ 预算 + 一个淡入」对任何规模都成立。
 */
export function revealStaggerFor(count: number, reduce: boolean): number {
  if (reduce || count <= 1) return 0;
  const byBudget = REVEAL_TOTAL_BUDGET_MS / (count - 1);
  if (byBudget <= REVEAL_STAGGER_MIN_MS) return byBudget;
  return Math.min(byBudget, REVEAL_STAGGER_MAX_MS);
}

/**
 * 某个节点的淡入进度（0→1），强 ease-out（三次方，≈ `cubic-bezier(0.23, 1, 0.32, 1)`）。
 * 抽成纯函数以便单测锁住时序，而不是靠肉眼看画布。
 */
export function revealFactor(
  now: number,
  reveal: RenderReveal | null,
  index: number,
): number {
  if (!reveal) return 1;
  const elapsed = now - reveal.startAt - (reveal.delayMs[index] ?? 0);
  // 还没轮到自己 → 完全不可见；恰好到点 → 进度 0（淡入刚开始）
  if (elapsed < 0) return 0;
  // 无淡入时长（或已走完）→ 立即完全可见
  if (reveal.fadeMs <= 0 || elapsed >= reveal.fadeMs) return 1;
  const t = elapsed / reveal.fadeMs;
  return 1 - (1 - t) ** 3;
}
