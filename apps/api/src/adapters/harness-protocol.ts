/**
 * Harness SDK 协议与输出纯解析函数：
 * JSON 合同分类、token 用量聚合、流式 text-chunks 增量提取、原生资源识别与错误分类。
 */
import {
  JsonRpcResponseError,
  RequestTimeoutError,
  SdkProtocolError,
  TransportClosedError,
} from '@deepseek-ai/dsh-sdk-client';
import type {
  RuntimeFailure,
  RuntimeOutputKind,
  RuntimeUsage,
} from '../ports/runtime.port';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const value = JSON.parse(text) as unknown;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false };
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function topLevelObjects(text: string): string[] {
  const found: string[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        found.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return found;
}

export function classifyModelText(text: string): { outputKind: RuntimeOutputKind; json: unknown | null } {
  const trimmed = text.trim();
  if (!trimmed) return { outputKind: 'bad-json', json: null };
  const whole = parseObject(trimmed);
  if (whole.ok) return { outputKind: 'json', json: whole.value };
  const blocks = topLevelObjects(trimmed);
  const parsed = blocks.flatMap((block) => {
    const item = parseObject(block);
    return item.ok ? [item.value] : [];
  });
  if (blocks.length > 1 && parsed.length > 1) return { outputKind: 'duplicate-contract', json: null };
  if (parsed.length === 1 && blocks.length === 1) return { outputKind: 'json', json: parsed[0] };
  return { outputKind: 'bad-json', json: null };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function usageOf(raw: unknown): RuntimeUsage | 'absent' | 'unknown' {
  if (!isRecord(raw)) return 'absent';
  const event = raw.params && isRecord(raw.params) && isRecord(raw.params.event) ? raw.params.event : raw;
  // rc.3 把用量挂在 assistant/message 上；step/end 只有 {turn, step}。
  if (!isRecord(event) || event.type !== 'assistant/message') return 'absent';
  const data = isRecord(event.data) ? event.data : null;
  if (!data || !('usage' in data)) return 'absent';
  const usage = data.usage;
  if (!isRecord(usage)) return 'unknown';
  if (!isFiniteNumber(usage.inputTokens) || !isFiniteNumber(usage.outputTokens)) return 'unknown';
  if ('cacheReadTokens' in usage && usage.cacheReadTokens !== undefined && !isFiniteNumber(usage.cacheReadTokens)) {
    return 'unknown';
  }
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: isFiniteNumber(usage.cacheReadTokens) ? usage.cacheReadTokens : null,
  };
}

export function readRuntimeUsage(events: readonly unknown[]): RuntimeUsage | null {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens: number | null = null;
  let sawUsage = false;
  for (const raw of events) {
    const usage = usageOf(raw);
    if (usage === 'absent') continue;
    if (usage === 'unknown') return null;
    sawUsage = true;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    if (usage.cacheReadTokens !== null) cacheReadTokens = (cacheReadTokens ?? 0) + usage.cacheReadTokens;
  }
  return sawUsage ? { inputTokens, outputTokens, cacheReadTokens } : null;
}

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

export function classifyError(error: unknown): RuntimeFailure {
  if (error instanceof TransportClosedError || (error instanceof Error && error.name === 'TransportClosedError')) {
    return 'transport-closed';
  }
  if (error instanceof RequestTimeoutError) return 'timeout';
  if (error instanceof SdkProtocolError || error instanceof JsonRpcResponseError) return 'protocol-error';
  return 'runtime-error';
}

/** 从 rc.3 assistant/message 的 data.stream 提取 text-chunks 文本增量。 */
export function textDelta(notification: unknown): string | null {
  if (!isRecord(notification) || notification.method !== 'session.event') return null;
  const params = isRecord(notification.params) ? notification.params : null;
  const event = params && isRecord(params.event) ? params.event : null;
  if (!event || event.type !== 'assistant/message') return null;
  const data = isRecord(event.data) ? event.data : null;
  const stream = data && Array.isArray(data.stream) ? data.stream : null;
  if (!stream) return null;
  let text = '';
  for (const entry of stream) {
    if (!isRecord(entry) || entry.type !== 'text-chunks') continue;
    const texts = Array.isArray(entry.texts) ? entry.texts : [];
    for (const piece of texts) if (typeof piece === 'string') text += piece;
  }
  return text || null;
}

export function nativeResourceFromNotification(notification: unknown): {
  sessionId: string;
  kind: 'native-session' | 'native-fork';
  parentSessionId?: string;
} | null {
  if (!isRecord(notification) || typeof notification.method !== 'string' || !isRecord(notification.params)) return null;
  const params = notification.params;
  if (notification.method === 'subagent.started' || notification.method === 'subagent.finished') {
    return typeof params.childSessionId === 'string' && typeof params.parentSessionId === 'string'
      ? { sessionId: params.childSessionId, kind: 'native-fork', parentSessionId: params.parentSessionId }
      : null;
  }
  if (notification.method === 'session.event' || notification.method === 'session.status') {
    return typeof params.sessionId === 'string' ? { sessionId: params.sessionId, kind: 'native-session' } : null;
  }
  return null;
}
