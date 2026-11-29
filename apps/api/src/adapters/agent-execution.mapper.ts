/**
 * AgentExecution 行映射、幂等字段比对与分页/重试边界校验辅助函数。
 */
import type { ExecutionRun } from '@prisma/client';
import type { RunState } from '@walker/shared';
import type { AgentExecutionDraft, AgentExecutionRecord } from '../ports/agent-execution.repository';

function assertionOf(value: unknown): AgentExecutionRecord['assertion'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as { verdict?: unknown; reason?: unknown };
  if (row.verdict !== 'pass' && row.verdict !== 'fail' && row.verdict !== 'review') return null;
  return { verdict: row.verdict, reason: typeof row.reason === 'string' ? row.reason : '' };
}

export function mapExecutionRun(row: ExecutionRun): AgentExecutionRecord {
  return {
    id: row.id,
    kind: row.kind,
    origin: row.origin as AgentExecutionRecord['origin'],
    actor: row.actor,
    actorScope: row.actorScope,
    agentRevisionId: row.agentRevisionId,
    deploymentId: row.deploymentId,
    placementKey: row.placementKey,
    deploymentGeneration: row.deploymentGeneration,
    contentSnapshotId: row.contentSnapshotId,
    requestKey: row.requestKey,
    inputHash: row.inputHash,
    resourceScope: row.resourceScope as AgentExecutionRecord['resourceScope'],
    deadline: row.deadline,
    input: row.input,
    parentRunId: row.parentRunId,
    grantId: row.grantId,
    state: row.state as RunState,
    attempt: row.attempt,
    leaseOwner: row.leaseOwner,
    leaseEpoch: row.leaseEpoch,
    leaseUntil: row.leaseUntil,
    stopReason: row.stopReason as AgentExecutionRecord['stopReason'],
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    elapsedMs: row.elapsedMs,
    testCaseId: row.testCaseId,
    suiteVersion: row.suiteVersion,
    configHash: row.configHash,
    assertion: assertionOf(row.assertion),
    legacySource: row.legacySource,
    legacyId: row.legacyId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function matchesExecutionDraft(
  row: ExecutionRun,
  draft: Omit<AgentExecutionDraft, 'conversationId'>,
): boolean {
  return (
    row.inputHash === draft.inputHash &&
    row.kind === draft.kind &&
    row.origin === draft.origin &&
    row.actor === draft.actor &&
    row.agentRevisionId === draft.agentRevisionId &&
    row.deploymentId === (draft.deploymentId ?? null) &&
    row.placementKey === (draft.placementKey ?? null) &&
    row.deploymentGeneration === (draft.deploymentGeneration ?? null) &&
    row.contentSnapshotId === (draft.contentSnapshotId ?? null) &&
    row.parentRunId === (draft.parentRunId ?? null) &&
    row.grantId === (draft.grantId ?? null) &&
    JSON.stringify(row.resourceScope) === JSON.stringify(draft.resourceScope ?? null)
  );
}

export function assertBoundedLimit(limit: number, max: number, label: string): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new Error(`${label}必须在 1–${max} 之间`);
  }
}

export function isRetryableEventWriteError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /unique|Unique|P2002/.test(message) ||
    /locked|busy|P2024|P2034|P1008|Socket timeout/i.test(message) ||
    /P2028|Transaction already closed|Transaction API error|expired transaction/i.test(message)
  );
}
