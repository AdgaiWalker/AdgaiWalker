/**
 * 代码结构体检基线契约（`scripts/architecture-baseline.json`）。
 */
import type { AcceptedCodeDebt } from './code-debt.js';
import {
  checkSchemaVersion,
  collect,
  everyItem,
  isRecord,
  isStringArray,
  isStringMatrix,
  type ParseResult,
} from './guards.js';

export const CODE_GRAPH_SCHEMA_VERSION = 1;
export type ArtifactParse<T> = ParseResult<T>;

export type ArchitectureBaseline = {
  schemaVersion: number;
  generatedAt: string;
  sourceCommit: string;
  accepted: AcceptedCodeDebt;
};

const isFromTo = (v: unknown) => isRecord(v) && typeof v.from === 'string' && typeof v.to === 'string';

export function parseArchitectureBaseline(raw: unknown): ArtifactParse<ArchitectureBaseline> {
  if (!isRecord(raw)) return { ok: false, reason: 'architecture-baseline.json 不是 JSON 对象' };
  const version = checkSchemaVersion(
    raw,
    CODE_GRAPH_SCHEMA_VERSION,
    '请重跑 pnpm verify:architecture --update-baseline',
  );
  if (version) return { ok: false, reason: version };
  const accepted = raw.accepted;
  const problems = collect(
    [!isRecord(accepted), 'accepted 必须是对象'],
    [!isRecord(accepted) || !isStringMatrix(accepted.cycles), 'accepted.cycles 必须是字符串数组的数组'],
    [!isRecord(accepted) || !isStringArray(accepted.unresolved), 'accepted.unresolved 必须是字符串数组'],
    [!isRecord(accepted) || !isStringArray(accepted.unreachable), 'accepted.unreachable 必须是字符串数组'],
    [!isRecord(accepted) || !everyItem(accepted.reverseDependencies, isFromTo), 'accepted.reverseDependencies 条目缺 from/to'],
    [typeof raw.generatedAt !== 'string', 'generatedAt 必须是字符串'],
    [typeof raw.sourceCommit !== 'string', 'sourceCommit 必须是字符串'],
  );
  return problems.length > 0
    ? { ok: false, reason: `architecture-baseline.json 形状不对：${problems.join('；')}` }
    : { ok: true, value: raw as ArchitectureBaseline };
}
