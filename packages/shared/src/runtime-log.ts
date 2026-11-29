export const RUNTIME_LOG_CHANNELS = ['task', 'chat', 'sys'] as const;
export type RuntimeLogChannel = (typeof RUNTIME_LOG_CHANNELS)[number];

export const RUNTIME_LOG_CHANNEL_LABELS: Record<RuntimeLogChannel, string> = {
  task: '任务',
  chat: '对话',
  sys: '系统',
};

export function isRuntimeLogChannel(value: unknown): value is RuntimeLogChannel {
  return typeof value === 'string' && (RUNTIME_LOG_CHANNELS as readonly string[]).includes(value);
}

export const RUNTIME_LOG_LEVELS = ['info', 'warn', 'error'] as const;
export type RuntimeLogLevel = (typeof RUNTIME_LOG_LEVELS)[number];

/** 内存纪律（2C2G 起家的约束）：800 行 × 单行 2KB 上限约 2MB。 */
export const RUNTIME_LOG_BUFFER_LIMIT = 800;
export const RUNTIME_LOG_LINE_MAX_BYTES = 2_048;
export const RUNTIME_LOG_PAGE_LIMIT_MAX = 500;

export interface RuntimeLogEntry {
  ts: string;
  channel: RuntimeLogChannel;
  level: RuntimeLogLevel;
  text: string;
  requestId: string | null;
  truncated: boolean;
}

export interface RuntimeLogPage {
  entries: RuntimeLogEntry[];
  counts: Record<RuntimeLogChannel, number>;
  dropped: number;
}

const TASK_CONTEXT_HINTS = [
  'execution',
  'release',
  'publish',
  'reminder',
  'outbox',
  'scheduler',
  'retention',
  'deletion',
  'export',
  'workstation',
  'deployment',
  'reminder-scan',
];

const CHAT_CONTEXT_HINTS = [
  'assistant',
  'harness',
  'model',
  'llm',
  'conversation',
  'intake',
  'nextstep',
];

export function channelForContext(context: string | null | undefined): RuntimeLogChannel {
  const value = (context ?? '').trim().toLowerCase();
  if (!value) return 'sys';
  if (TASK_CONTEXT_HINTS.some((hint) => value.includes(hint))) return 'task';
  if (CHAT_CONTEXT_HINTS.some((hint) => value.includes(hint))) return 'chat';
  return 'sys';
}

const ERROR_TEXT_PATTERN = /error|exception|failed|failure|fatal|crash|panic|unhandled|错误|失败|异常|崩溃|拒绝/iu;
const WARN_TEXT_PATTERN = /warn|warning|degrad|deprecated|retry|timeout|警告|降级|冷却|熔断|超时|重试|重连|兜底/iu;

export function levelForText(text: string): RuntimeLogLevel {
  if (ERROR_TEXT_PATTERN.test(text)) return 'error';
  if (WARN_TEXT_PATTERN.test(text)) return 'warn';
  return 'info';
}

/** 调用点等级与文本等级取更高者：logger.warn 里写了"失败"，它在界面上就是报错。 */
export function combineRuntimeLogLevel(
  callSite: RuntimeLogLevel,
  text: string,
): RuntimeLogLevel {
  const fromText = levelForText(text);
  const rank: Record<RuntimeLogLevel, number> = { info: 0, warn: 1, error: 2 };
  return rank[fromText] > rank[callSite] ? fromText : callSite;
}

export function isRuntimeErrorEntry(entry: Pick<RuntimeLogEntry, 'level' | 'text'>): boolean {
  return entry.level === 'error' || levelForText(entry.text) === 'error';
}

export function isRuntimeWarningEntry(entry: Pick<RuntimeLogEntry, 'level' | 'text'>): boolean {
  return !isRuntimeErrorEntry(entry) && (entry.level === 'warn' || levelForText(entry.text) === 'warn');
}

const ELLIPSIS = '…';

function utf8SizeOf(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) bytes += utf8SizeOf(ch);
  return bytes;
}

/** 超长行按 UTF-8 字节截断，留一个省略号位置；返回值必须告诉调用方"这只是半句"。 */
export function truncateRuntimeLogText(
  text: string,
  maxBytes: number = RUNTIME_LOG_LINE_MAX_BYTES,
): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: '', truncated: text.length > 0 };
  if (utf8Length(text) <= maxBytes) return { text, truncated: false };
  const reserve = utf8SizeOf(ELLIPSIS);
  let bytes = 0;
  let out = '';
  for (const ch of text) {
    const size = utf8SizeOf(ch);
    if (bytes + size > maxBytes - reserve) break;
    out += ch;
    bytes += size;
  }
  return { text: out + ELLIPSIS, truncated: true };
}

/** 一条日志压成一行：换行会破坏"一行一条"的流式观感，这里统一压平。 */
export function flattenRuntimeLogText(text: string): string {
  return text.replace(/\s*\r?\n\s*/gu, ' ⏎ ').trim();
}

/**
 * 采集侧唯一入口：脱敏 → 压平 → 截断 → 定频道定级 → 盖章。
 * 顺序不能改：先脱敏再截断，避免把凭据截成半截后逃过匹配。
 */
export function prepareRuntimeLogEntry(input: {
  ts: Date;
  context?: string | null;
  level?: RuntimeLogLevel;
  text: string;
  requestId?: string | null;
  redact?: (text: string) => string;
}): RuntimeLogEntry {
  const redact = input.redact ?? ((text: string) => text);
  const safe = truncateRuntimeLogText(flattenRuntimeLogText(redact(String(input.text ?? ''))));
  const callSite = input.level ?? 'info';
  return {
    ts: input.ts.toISOString(),
    channel: channelForContext(input.context),
    level: combineRuntimeLogLevel(callSite, safe.text),
    text: safe.text,
    requestId: input.requestId ?? null,
    truncated: safe.truncated,
  };
}

/** 极简后台 UI 埋点事件白名单（与 docs/admin-telemetry-events.md 唯一对齐）。 */
export const ADMIN_UI_EVENT_NAMES = [
  'admin.page_view',
  'editor.save_completed',
  'publish.flow_started',
  'publish.flow_completed',
  'publish.flow_abandoned',
  'drawer.opened',
  'ai.silent_degraded',
  'app.version_drift_refreshed',
] as const;
export type AdminUiEventName = (typeof ADMIN_UI_EVENT_NAMES)[number];

export function isAdminUiEventName(value: unknown): value is AdminUiEventName {
  return typeof value === 'string' && (ADMIN_UI_EVENT_NAMES as readonly string[]).includes(value);
}

/** 将受控 UI 埋点压平为单行文本（仅保留标量键值，最多 8 项，单值 ≤ 64 字符）。 */
export function formatAdminUiEventLine(
  event: AdminUiEventName,
  props?: Record<string, unknown>,
): string {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return `[ui] ${event}`;
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(props)) {
    if (pairs.length >= 8) break;
    if (!/^[a-zA-Z0-9_.-]{1,32}$/u.test(key)) continue;
    if (typeof value === 'string') {
      const clean = value.replace(/\s+/gu, ' ').trim().slice(0, 64);
      pairs.push(`${key}=${clean}`);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      pairs.push(`${key}=${value}`);
    } else if (typeof value === 'boolean') {
      pairs.push(`${key}=${value ? '1' : '0'}`);
    }
  }
  return pairs.length > 0 ? `[ui] ${event} ${pairs.join(' ')}` : `[ui] ${event}`;
}
