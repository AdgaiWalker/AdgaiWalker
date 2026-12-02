/**
 * 执行运行合同、策略交集、进程恢复判定与运行查询 API 解析。
 */
import { isRecord, parseBoundedInt } from './guards.js';

export const RUN_ORIGINS = ['public', 'admin', 'system'] as const;
export type RunOrigin = (typeof RUN_ORIGINS)[number];

export const RUN_STATES = [
  'QUEUED', 'CLAIMED', 'RUNNING', 'STOPPING', 'UNKNOWN',
  'SUCCEEDED', 'FAILED', 'CANCELLED',
] as const;
export type RunState = (typeof RUN_STATES)[number];

export const RUN_STOP_REASONS = [
  'user', 'deadline', 'quota', 'shutdown', 'lease-lost', 'runtime-error',
] as const;
export type RunStopReason = (typeof RUN_STOP_REASONS)[number];

export const AGENT_ACTIONS = [
  'content:read', 'agent:run', 'content:propose', 'content:approve',
  'content:apply', 'content:publish', 'reminder:scan',
] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

export type ResourceScope = {
  kind: 'agent' | 'content' | 'placement' | 'reminder';
  ids: string[];
};

export type AgentConfigHash = string;

export const TERMINAL_RUN_STATES = ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type TerminalRunState = (typeof TERMINAL_RUN_STATES)[number];

export function isRunTerminal(state: RunState): state is TerminalRunState {
  return (TERMINAL_RUN_STATES as readonly string[]).includes(state);
}

const TRANSITIONS: Record<RunState, readonly RunState[]> = {
  QUEUED: ['CLAIMED', 'CANCELLED', 'FAILED'],
  CLAIMED: ['RUNNING', 'STOPPING', 'UNKNOWN', 'FAILED'],
  RUNNING: ['STOPPING', 'UNKNOWN', 'SUCCEEDED', 'FAILED'],
  STOPPING: ['UNKNOWN', 'CANCELLED', 'FAILED'],
  UNKNOWN: ['CANCELLED', 'FAILED'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
};

export function canTransitionRun(from: RunState, to: RunState): boolean {
  return Object.hasOwn(TRANSITIONS, from) && TRANSITIONS[from].includes(to);
}

export function stopOutcome(cause: 'user' | 'deadline'): { state: 'CANCELLED' | 'FAILED'; stopReason: 'user' | 'deadline' } {
  return cause === 'user'
    ? { state: 'CANCELLED', stopReason: 'user' }
    : { state: 'FAILED', stopReason: 'deadline' };
}

export function originAllowsAction(origin: RunOrigin, action: AgentAction): boolean {
  if (!AGENT_ACTIONS.includes(action)) return false;
  if (origin === 'public') return action === 'content:read' || action === 'agent:run';
  if (origin === 'system') return action === 'content:read' || action === 'reminder:scan';
  return origin === 'admin';
}

export const RUN_KINDS = ['chat', 'test', 'file', 'workstation'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export type ExecutionSubmit = {
  requestKey: string;
  kind: RunKind;
  agentRevisionId: string;
  input: string;
  targetId?: string;
};

export function parseExecutionSubmit(value: unknown, maxInputLength = 20_000): ExecutionSubmit | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.some((key) => !['requestKey', 'kind', 'agentRevisionId', 'input', 'targetId'].includes(key))) return null;
  if (typeof value.requestKey !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(value.requestKey)) return null;
  if (typeof value.kind !== 'string' || !RUN_KINDS.includes(value.kind as RunKind)) return null;
  if (typeof value.agentRevisionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.agentRevisionId)) return null;
  if (typeof value.input !== 'string' || !value.input.trim() || value.input.length > maxInputLength) return null;
  if (value.targetId !== undefined && (typeof value.targetId !== 'string' || !/^[a-zA-Z0-9_/-]{1,200}$/.test(value.targetId))) return null;
  return {
    requestKey: value.requestKey,
    kind: value.kind as RunKind,
    agentRevisionId: value.agentRevisionId,
    input: value.input,
    ...(value.targetId === undefined ? {} : { targetId: value.targetId }),
  };
}

export interface ProcessIdentity {
  pid: number;
  startedAt: string;
}

export type ProcessObservation = 'alive' | 'exited' | 'reused' | 'unstarted' | 'unproven';

export function recoveryDisposition(observation: ProcessObservation): 'release' | 'occupy' {
  return observation === 'exited' || observation === 'unstarted' ? 'release' : 'occupy';
}

export interface ExecutionRunRequest {
  grantId: string;
  submit: ExecutionSubmit;
}

export function parseExecutionRunRequest(value: unknown): ExecutionRunRequest | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).some((key) => !['idempotencyKey', 'kind', 'agentRevisionId', 'input', 'targetId', 'grantId'].includes(key))) return null;
  if (typeof value.grantId !== 'string' || !/^[a-f0-9]{64}$/.test(value.grantId)) return null;
  const submit = parseExecutionSubmit({
    requestKey: value.idempotencyKey,
    kind: value.kind,
    agentRevisionId: value.agentRevisionId,
    input: value.input,
    ...(value.targetId === undefined ? {} : { targetId: value.targetId }),
  });
  return submit ? { grantId: value.grantId, submit } : null;
}

export function parseRunCursor(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;
  return /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : 'invalid';
}

export function parseEventCursor(value: string | undefined): number | null {
  if (value !== undefined && value !== '' && !/^\d+$/.test(value)) return null;
  return parseBoundedInt(value, 0, 1_000_000, 0);
}

export interface ExecutionRunView {
  id: string;
  state: RunState;
  kind: string;
  origin: RunOrigin;
  actor: string;
  agentRevisionId: string | null;
  grantId: string | null;
  idempotencyKey: string;
  input: string | null;
  stopReason: RunStopReason | null;
  tokensIn: number | null;
  tokensOut: number | null;
  elapsedMs: number | null;
  deadline: string | null;
  createdAt: string;
}

export interface ExecutionRunListItem extends ExecutionRunView {
  agentId: string | null;
  agentName: string | null;
}

export interface ExecutionEventView {
  seq: number;
  kind: 'text' | 'usage';
  text: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  createdAt: string;
}
