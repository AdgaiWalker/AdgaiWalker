/**
 * 运营活动流：契约与归并/筛选纯函数（唯一来源）。
 *
 * 个人 Wiki 站主真正要看的只有三类访客侧实时信号：
 * - visitor：访客在文章页或工具页的提问
 * - feedback：读者对文章点的「有用 / 需补充 / 已过时」与留言（点击直达对应文章编辑页）
 * - search：站内搜索 0 命中搜空词（点击直达新建文章并预填标题）
 *
 * 三条纪律：
 * ① 事实时间倒序，不漂移；同刻并列用 key 定序，保证分页稳定。
 * ② 读取时投影，不落第二真相源；删了源记录，流里就没有。
 * ③ 分页如实降级：跨源归并只保证每源最近 N 条内有序；翻深建议按类型筛。
 */

export const ACTIVITY_KINDS = ['visitor', 'feedback', 'search'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  visitor: '访客提问',
  feedback: '读者反馈',
  search: '搜空词',
};

export function isActivityKind(value: unknown): value is ActivityKind {
  return typeof value === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(value);
}

export const ACTIVITY_SEVERITIES = ['info', 'warn', 'error'] as const;
export type ActivitySeverity = (typeof ACTIVITY_SEVERITIES)[number];

export const ACTIVITY_SEVERITY_LABELS: Record<ActivitySeverity, string> = {
  info: '正常',
  warn: '待关注',
  error: '异常',
};

export interface ActivityEvent {
  /** 稳定行键：kind + 来源 id（同源同 id 只出现一次） */
  key: string;
  /** 事实时间（ISO） */
  ts: string;
  kind: ActivityKind;
  severity: ActivitySeverity;
  /** 一行摘要：站主扫一眼就知道发生了什么 */
  title: string;
  /** 副信息（轮数、状态码、来源等），可空 */
  detail: string | null;
  /** 来源回指：前端据此跳会话详情、文章编辑页或预填新建文章，永不伪造 */
  provenance: {
    kind: ActivityKind;
    /** 各源主键：conversationId / feedbackId / searchMiss id */
    id: string;
    /** 关联目标参数（如 feedback 对应的文章 slug、clue 标记、search 对应的搜空词），没有为 null */
    ref: string | null;
  };
}

export interface ActivityPage {
  events: ActivityEvent[];
  /** 每源参与归并前取多少条。分页精度受它约束。 */
  sourceLimit: number;
  /** 下一页游标：最后一条的 ts；没有更早为 null */
  next: string | null;
}

export interface ActivityCounts {
  /** 近 30 天待跟进读者反馈（需补充 + 已过时） */
  feedbackActionable: number;
  /** 近 7 天失败回答数 */
  runsFailed: number;
  /** 近 7 天降级回答数 */
  answersDegraded: number;
  /** 工作区领先最近一次已确证发布的条目数（没有发布事实时为 null，不是 0） */
  releaseWorkingAhead: number | null;
}

// ── 归并与排序 ────────────────────────────────────────────────────────

export function compareActivity(a: ActivityEvent, b: ActivityEvent): number {
  if (a.ts !== b.ts) return a.ts < b.ts ? 1 : -1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** 归并各源投影：去重（按 key）、按时间倒序、截断。纯函数，前后端共用。 */
export function mergeActivity(
  sources: readonly (readonly ActivityEvent[])[],
  limit: number,
): ActivityEvent[] {
  const byKey = new Map<string, ActivityEvent>();
  for (const source of sources) {
    for (const event of source) byKey.set(event.key, event);
  }
  return [...byKey.values()].sort(compareActivity).slice(0, limit);
}

// ── 筛选 ──────────────────────────────────────────────────────────────

export function filterActivity(
  events: readonly ActivityEvent[],
  kinds: readonly ActivityKind[],
): ActivityEvent[] {
  if (kinds.length === 0) return [...events];
  const allow = new Set<ActivityKind>(kinds);
  return events.filter((event) => allow.has(event.kind));
}

/** 分页游标：取严格早于 before 的事件（before 为空取最新）。 */
export function beforeCursor(events: readonly ActivityEvent[], before?: string | null): ActivityEvent[] {
  if (!before) return [...events];
  return events.filter((event) => event.ts < before);
}

// ── 查询参数解析（非法就拒，不静默兜默认值） ──────────────────────────

export const ACTIVITY_PAGE_LIMIT_MAX = 50;

export function parseActivityLimit(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return ACTIVITY_PAGE_LIMIT_MAX;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > ACTIVITY_PAGE_LIMIT_MAX) return null;
  return value;
}

/** kind 列表：逗号分隔；空 = 全部；出现未知值整体拒绝（不猜）。 */
export function parseActivityKinds(raw: unknown): ActivityKind[] | null {
  if (raw === undefined || raw === null || raw === '') return [];
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length === 0) return [];
  const kinds: ActivityKind[] = [];
  for (const part of parts) {
    if (!isActivityKind(part)) return null;
    if (!kinds.includes(part)) kinds.push(part);
  }
  return kinds;
}

export function parseActivityBefore(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return null;
  return Number.isFinite(Date.parse(raw)) ? raw : null;
}

// ── 摘要格式（服务端拼，前后端一致） ──────────────────────────────────

export function visitorTitle(question: string | null, _turnCount: number): string {
  const oneLine = (question ?? '').replace(/\s+/gu, ' ').trim();
  const clipped = oneLine.length > 40 ? oneLine.slice(0, 40) + '…' : oneLine;
  return clipped.length > 0 ? clipped : '(未记录提问)';
}

const FEEDBACK_SIGNAL_LABELS: Record<string, string> = {
  outdated: '已过时',
  'needs-more': '需补充',
  useful: '有用',
};

export function feedbackTitle(signal: string, contentId: string, note: string | null): string {
  const prefix = FEEDBACK_SIGNAL_LABELS[signal] ?? signal;
  const cleanNote = (note ?? '').replace(/\s+/gu, ' ').trim();
  const clipped = cleanNote.length > 36 ? cleanNote.slice(0, 36) + '…' : cleanNote;
  return clipped.length > 0 ? `${prefix} · ${contentId}：${clipped}` : `${prefix} · ${contentId}`;
}

export function searchMissTitle(query: string): string {
  const clean = query.replace(/\s+/gu, ' ').trim();
  const clipped = clean.length > 40 ? clean.slice(0, 40) + '…' : clean;
  return `搜索无结果：「${clipped}」`;
}
