/**
 * 代码图谱三份落盘产物的契约层与唯一校验点。
 */
import { codeDependencyEdges, type CodeGraph, type CodeGraphHealth } from './code-graph.js';
import type { AcceptedCodeDebt } from './code-debt.js';
import {
  checkSchemaVersion,
  collect,
  everyItem,
  isNumber,
  isRecord,
  isStringArray,
  isStringMatrix,
  type ParseResult,
} from './guards.js';

export const CODE_GRAPH_SCHEMA_VERSION = 1;
export type ArtifactParse<T> = ParseResult<T>;
export type CodeGraphArtifact = CodeGraph & { schemaVersion: number };

export type CodeGraphCounts = {
  files: number;
  attachments: number;
  tags: number;
  ghosts: number;
  edges: { total: number; dependency: number };
};

export type CodeGraphHealthArtifact = CodeGraphHealth & {
  schemaVersion: number;
  sourceCommit: string;
  generatedAt: string;
  counts: CodeGraphCounts;
};

export type ArchitectureBaseline = {
  schemaVersion: number;
  generatedAt: string;
  sourceCommit: string;
  accepted: AcceptedCodeDebt;
};

export function codeGraphCounts(graph: CodeGraph): CodeGraphCounts {
  const byKind = { files: 0, attachments: 0, tags: 0, ghosts: 0 };
  for (const node of graph.nodes) {
    if (node.kind === 'note') byKind.files += 1;
    else if (node.kind === 'attachment') byKind.attachments += 1;
    else if (node.kind === 'tag') byKind.tags += 1;
    else byKind.ghosts += 1;
  }
  return { ...byKind, edges: { total: graph.edges.length, dependency: codeDependencyEdges(graph).length } };
}

const NODE_KINDS = new Set(['note', 'ghost', 'tag', 'attachment']);
const EDGE_KINDS = new Set(['link', 'embed', 'tag', 'attachment']);

const isGraphNode = (v: unknown) => isRecord(v) && typeof v.id === 'string' && NODE_KINDS.has(String(v.kind));
const isGraphEdge = (v: unknown) => isRecord(v) && typeof v.source === 'string' && typeof v.target === 'string' && EDGE_KINDS.has(String(v.kind));
const isFromTo = (v: unknown) => isRecord(v) && typeof v.from === 'string' && typeof v.to === 'string';
const isCounts = (v: unknown) =>
  isRecord(v) && isNumber(v.files) && isNumber(v.attachments) && isNumber(v.tags) && isNumber(v.ghosts) &&
  isRecord(v.edges) && isNumber(v.edges.total) && isNumber(v.edges.dependency);

function parseArtifact<T>(
  raw: unknown,
  label: string,
  check: (obj: Record<string, unknown>) => string[],
): ArtifactParse<T> {
  if (!isRecord(raw)) return { ok: false, reason: `${label} 不是 JSON 对象` };
  const version = checkSchemaVersion(raw, CODE_GRAPH_SCHEMA_VERSION, '请重跑 pnpm code:gen');
  if (version) return { ok: false, reason: version };
  const problems = check(raw);
  return problems.length > 0 ? { ok: false, reason: `${label} 形状不对：${problems.join('；')}` } : { ok: true, value: raw as T };
}

export function parseCodeGraphArtifact(raw: unknown): ArtifactParse<CodeGraphArtifact> {
  return parseArtifact<CodeGraphArtifact>(raw, 'codegraph.json', (r) =>
    collect(
      [!Array.isArray(r.nodes), 'nodes 必须是数组'],
      [Array.isArray(r.nodes) && !r.nodes.every(isGraphNode), 'nodes 存在缺 id/kind 的节点'],
      [!Array.isArray(r.edges), 'edges 必须是数组'],
      [Array.isArray(r.edges) && !r.edges.every(isGraphEdge), 'edges 存在缺 source/target/kind 的边'],
      [typeof r.generatedAt !== 'string', 'generatedAt 必须是字符串'],
      [!isNumber(r.seed), 'seed 必须是数字'],
    ),
  );
}

export function parseCodeGraphHealthArtifact(raw: unknown): ArtifactParse<CodeGraphHealthArtifact> {
  return parseArtifact<CodeGraphHealthArtifact>(raw, 'codegraph-health.json', (r) =>
    collect(
      [!isStringArray(r.entries), 'entries 必须是字符串数组'],
      [!isStringMatrix(r.cycles), 'cycles 必须是字符串数组的数组'],
      [!everyItem(r.unresolved, (i) => isRecord(i) && typeof i.specifier === 'string' && isStringArray(i.importers)), 'unresolved 条目缺 specifier/importers'],
      [!isStringArray(r.unreachable), 'unreachable 必须是字符串数组'],
      [!everyItem(r.reverseDependencies, isFromTo), 'reverseDependencies 条目缺 from/to'],
      [!everyItem(r.hubs, (i) => isRecord(i) && typeof i.path === 'string' && isNumber(i.linkDegree)), 'hubs 条目缺 path/linkDegree'],
      [!everyItem(r.largeFiles, (i) => isRecord(i) && typeof i.path === 'string' && isNumber(i.lines)), 'largeFiles 条目缺 path/lines'],
      [!everyItem(r.nominated, (i) => isRecord(i) && typeof i.path === 'string' && isStringArray(i.nominatedBy)), 'nominated 条目缺 path/nominatedBy'],
      [typeof r.sourceCommit !== 'string', 'sourceCommit 必须是字符串'],
      [typeof r.generatedAt !== 'string', 'generatedAt 必须是字符串'],
      [!isCounts(r.counts), 'counts 形状不对（需 files/attachments/tags/ghosts 与 edges.total/edges.dependency）'],
    ),
  );
}

export function parseArchitectureBaseline(raw: unknown): ArtifactParse<ArchitectureBaseline> {
  return parseArtifact<ArchitectureBaseline>(raw, 'architecture-baseline.json', (r) => {
    const accepted = r.accepted;
    return collect(
      [!isRecord(accepted), 'accepted 必须是对象'],
      [!isRecord(accepted) || !isStringMatrix(accepted.cycles), 'accepted.cycles 必须是字符串数组的数组'],
      [!isRecord(accepted) || !isStringArray(accepted.unresolved), 'accepted.unresolved 必须是字符串数组'],
      [!isRecord(accepted) || !isStringArray(accepted.unreachable), 'accepted.unreachable 必须是字符串数组'],
      [!isRecord(accepted) || !everyItem(accepted.reverseDependencies, isFromTo), 'accepted.reverseDependencies 条目缺 from/to'],
      [typeof r.generatedAt !== 'string', 'generatedAt 必须是字符串'],
      [typeof r.sourceCommit !== 'string', 'sourceCommit 必须是字符串'],
    );
  });
}
