/**
 * Harness SDK 协议解析纯函数：token 用量提取与流式 text-chunks 增量提取。
 */
import { isRecord } from '@walker/shared/guards';

export interface RuntimeUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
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

export function readNotificationUsage(raw: unknown): RuntimeUsage | null {
  const usage = usageOf(raw);
  return usage === 'absent' || usage === 'unknown' ? null : usage;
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
