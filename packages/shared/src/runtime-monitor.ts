/**
 * 本地开发运行监控：请求指标与查询分页契约（日志分档与 UI 事件已拆入 runtime-log.ts）。
 */
import { rateOrNull } from './ops-stats.js';

export * from './runtime-log.js';

export const RUNTIME_REQUEST_OUTCOMES = [
  'success',
  'redirect',
  'client_error',
  'server_error',
  'interrupted',
] as const;
export type RuntimeRequestOutcome = (typeof RUNTIME_REQUEST_OUTCOMES)[number];

export const RUNTIME_REQUEST_OUTCOME_LABELS: Record<RuntimeRequestOutcome, string> = {
  success: '成功',
  redirect: '跳转',
  client_error: '客户端错误',
  server_error: '服务端错误',
  interrupted: '中断',
};

export const RUNTIME_REQUEST_BUFFER_LIMIT = 200;
export const RUNTIME_REQUEST_PAGE_LIMIT_MAX = 200;

/** 未匹配到路由时的占位：只记形状，不记 URL（query 永不入库、永不上界面）。 */
export const RUNTIME_UNMATCHED_ROUTE = '[unmatched]';

export interface RuntimeRequestEntry {
  ts: string;
  method: string;
  route: string;
  status: number;
  outcome: RuntimeRequestOutcome;
  durationMs: number;
  requestId: string | null;
  background: boolean;
}

export interface RuntimeMetrics {
  startedAt: string;
  uptimeMs: number;
  completed: number;
  failed: number;
  interrupted: number;
  inFlight: number;
  successRate: number | null;
  avgDurationMs: number | null;
  droppedLogLines: number;
  droppedRequests: number;
}

export interface RuntimeRequestPage {
  entries: RuntimeRequestEntry[];
}

export function outcomeForStatus(status: number): RuntimeRequestOutcome {
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'client_error';
  if (status >= 300) return 'redirect';
  return 'success';
}

export function isRuntimeRequestError(entry: Pick<RuntimeRequestEntry, 'outcome'>): boolean {
  return entry.outcome === 'client_error' || entry.outcome === 'server_error';
}

export function isHumanRuntimeRequest(entry: Pick<RuntimeRequestEntry, 'background'>): boolean {
  return !entry.background;
}

export function isRuntimeRequestInterrupted(entry: Pick<RuntimeRequestEntry, 'outcome'>): boolean {
  return entry.outcome === 'interrupted';
}

export function countsTowardSuccessRate(entry: Pick<RuntimeRequestEntry, 'outcome'>): boolean {
  return !isRuntimeRequestInterrupted(entry);
}

/** 路由模板：Express 的 route 模式只含参数名，不含参数值；拿不到写 [unmatched]。 */
export function routeTemplate(baseUrl: string | undefined, routePath: string | undefined): string {
  if (!routePath) return RUNTIME_UNMATCHED_ROUTE;
  const template = (baseUrl ?? '') + routePath;
  return template.length > 0 ? template : RUNTIME_UNMATCHED_ROUTE;
}

export function computeRuntimeMetrics(input: {
  startedAt: string;
  now: Date;
  completed: number;
  failed: number;
  interrupted: number;
  inFlight: number;
  totalDurationMs: number;
  droppedLogLines: number;
  droppedRequests: number;
}): RuntimeMetrics {
  const startedMs = Date.parse(input.startedAt);
  const uptimeMs = Number.isFinite(startedMs) ? Math.max(0, input.now.getTime() - startedMs) : 0;
  const successRate =
    input.completed > 0
      ? rateOrNull(input.completed - input.failed, input.completed)
      : null;
  const avgDurationMs =
    input.completed > 0 && Number.isFinite(input.totalDurationMs)
      ? Math.round(input.totalDurationMs / input.completed)
      : null;
  return {
    startedAt: input.startedAt,
    uptimeMs,
    completed: input.completed,
    failed: input.failed,
    interrupted: input.interrupted,
    inFlight: input.inFlight,
    successRate,
    avgDurationMs,
    droppedLogLines: input.droppedLogLines,
    droppedRequests: input.droppedRequests,
  };
}

/** 比率显示：null 一律「—」，不写 0%（与后台概览同一约定）。 */
export function formatRuntimeRatio(value: number | null): string {
  if (value === null) return '—';
  return (value * 100).toFixed(1).replace(/\.0$/u, '') + '%';
}

export function formatRuntimeDuration(value: number | null): string {
  return value === null ? '—' : value.toLocaleString('zh-CN') + ' ms';
}

/** 分页上限解析：null 表示参数非法（调用方按 400 拒绝）。 */
export function parseRuntimePageLimit(raw: unknown, max: number): number | null {
  if (raw === undefined || raw === null || raw === '') return max;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) return null;
  return value;
}

/** 布尔查询参数只接受明确的真值，其他一律 false。 */
export function parseRuntimeFlag(raw: unknown): boolean {
  return raw === true || raw === '1' || raw === 'true' || raw === 'yes';
}
