/**
 * jsonl 轨迹事件契约 v1（纯函数层，无 IO；只追加、读侧容错、词表唯一、正文不入轨）。
 */
import { isOneOf, isRecord } from './guards.js';

export const TRACE_CONTRACT_VERSION = 1;
export const TRACE_PAYLOAD_MAX_BYTES = 2_000;

export const TRACE_EVENT_TYPES = [
  'run.start',
  'stage.start',
  'stage.end',
  'model.usage',
  'tool.call',
  'tool.result',
  'gate.check',
  'run.end',
  'run.error',
  'raw',
] as const;

export type TraceEventType = (typeof TRACE_EVENT_TYPES)[number];
export const isTraceEventType = isOneOf(TRACE_EVENT_TYPES);

export const TRACE_SOURCES = ['api', 'dsh', 'publish'] as const;
export type TraceSource = (typeof TRACE_SOURCES)[number];
export const TRACE_RUN_KINDS = ['agent', 'assistant', 'publish'] as const;
export type TraceRunKind = (typeof TRACE_RUN_KINDS)[number];
export const TRACE_STAGES = ['input', 'model', 'tool', 'persist'] as const;
export type TraceStage = (typeof TRACE_STAGES)[number];
export const TRACE_RUN_STATUSES = ['SUCCESS', 'FAILED'] as const;
export type TraceRunStatus = (typeof TRACE_RUN_STATUSES)[number];
export const TRACE_GATES = ['published-fields', 'geo'] as const;
export type TraceGate = (typeof TRACE_GATES)[number];

export interface TracePayloadByType {
  'run.start': { kind: TraceRunKind; agentId?: string; target?: string };
  'stage.start': { stage: TraceStage; label: string };
  'stage.end': { stage: TraceStage; elapsedMs: number; data: Record<string, unknown> };
  'model.usage': { model: string; promptTokens: number; completionTokens: number; cacheHitTokens: number };
  'tool.call': { tool: string; paramsHash: string };
  'tool.result': { tool: string; ok: boolean; outputBytes: number };
  'gate.check': { gate: TraceGate; ok: boolean; missing: string[] };
  'run.end': { status: TraceRunStatus; elapsedMs: number; metrics: Record<string, unknown> };
  'run.error': { status: 'FAILED'; code: string; message: string; exitCode?: number };
  raw: { line: string };
}

export interface TraceEvent<T extends TraceEventType = TraceEventType> {
  v: number;
  seq: number;
  ts: number;
  runId: string;
  type: T;
  source: TraceSource;
  payload: TracePayloadByType[T];
}

export type NormalizedTraceEvent =
  | TraceEvent
  | { v: number; seq: number; ts: number; runId: string; type: string; source: string; payload: unknown };

const LEGACY_STAGES = new Set(['input', 'model']);
const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const asNumber = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function v1Envelope<T extends TraceEventType>(
  obj: Record<string, unknown>,
  type: T,
  payload: TracePayloadByType[T],
  seq = 0,
  source: TraceSource = 'api',
): TraceEvent<T> {
  return {
    v: TRACE_CONTRACT_VERSION,
    seq,
    ts: asNumber(obj.ts ?? obj.timestamp),
    runId: asString(obj.runId),
    type,
    source,
    payload,
  };
}

function preserveUnknown(obj: Record<string, unknown>): NormalizedTraceEvent {
  return {
    v: asNumber(obj.v),
    seq: asNumber(obj.seq),
    ts: asNumber(obj.ts ?? obj.timestamp),
    runId: asString(obj.runId),
    type: asString(obj.type ?? obj.event, 'unknown'),
    source: asString(obj.source, 'unknown'),
    payload: obj.payload ?? obj,
  };
}

/** 把已解析 JSON 规范化为 v1 信封（含旧事件兼容与高版本/未知字段透传）。 */
export function normalizeTraceEvent(input: unknown): NormalizedTraceEvent {
  if (!isRecord(input)) {
    return v1Envelope({}, 'raw', { line: String(input ?? '') });
  }

  if (typeof input.event === 'string' && input.v === undefined) {
    if (input.event === 'start') {
      return v1Envelope(input, 'run.start', {
        kind: 'agent',
        ...(typeof input.agentId === 'string' ? { agentId: input.agentId } : {}),
        ...(typeof input.targetFile === 'string' ? { target: input.targetFile } : {}),
      });
    }
    if (input.event === 'stage' && LEGACY_STAGES.has(asString(input.stage))) {
      const data: Record<string, unknown> = isRecord(input.data) ? { ...input.data } : {};
      if (typeof input.label === 'string' && data.label === undefined) data.label = input.label;
      return v1Envelope(input, 'stage.end', { stage: input.stage as TraceStage, elapsedMs: asNumber(input.elapsedMs), data });
    }
    if (input.event === 'done') {
      return v1Envelope(input, 'run.end', {
        status: input.status === 'FAILED' ? 'FAILED' : 'SUCCESS',
        elapsedMs: asNumber(input.elapsedMs),
        metrics: isRecord(input.metrics) ? input.metrics : {},
      });
    }
    if (input.event === 'error') {
      return v1Envelope(input, 'run.error', { status: 'FAILED', code: 'legacy-error', message: asString(input.error) });
    }
    return preserveUnknown(input);
  }

  if (input.v !== undefined && input.v !== TRACE_CONTRACT_VERSION) {
    return preserveUnknown(input);
  }

  if (isTraceEventType(input.type)) {
    const source = (TRACE_SOURCES as readonly string[]).includes(asString(input.source))
      ? (input.source as TraceSource)
      : 'api';
    return v1Envelope(input, input.type, (input.payload ?? {}) as TracePayloadByType[TraceEventType], asNumber(input.seq), source);
  }

  return preserveUnknown(input);
}

/** 解析一行 jsonl；空白返回 null，坏行降级为 raw。 */
export function parseTraceLine(line: string): NormalizedTraceEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    return normalizeTraceEvent(JSON.parse(trimmed));
  } catch {
    return v1Envelope({}, 'raw', { line: trimmed });
  }
}
