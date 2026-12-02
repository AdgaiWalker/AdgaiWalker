import { describe, expect, it } from 'vitest';
import { buildCodeGraph } from './code-graph.js';
import {
  CODE_GRAPH_SCHEMA_VERSION,
  codeGraphCounts,
  parseArchitectureBaseline,
  parseCodeGraphArtifact,
  parseCodeGraphHealthArtifact,
  type CodeGraphArtifact,
  type CodeGraphHealthArtifact,
} from './code-artifact.js';

const validGraphArtifact: CodeGraphArtifact = {
  schemaVersion: CODE_GRAPH_SCHEMA_VERSION, generatedAt: '2026-09-15T00:00:00.000Z', seed: 7,
  nodes: [{ id: 'note:apps/web/src/a.ts', kind: 'note', label: 'a', totalDegree: 0, linkDegree: 0, inDegree: 0, outDegree: 0, path: 'apps/web/src/a.ts', app: 'apps/web', extension: '.ts', created: '', lines: 1 }],
  edges: [],
};

const validHealthArtifact: CodeGraphHealthArtifact = {
  schemaVersion: CODE_GRAPH_SCHEMA_VERSION, entries: ['apps/web/src/main.tsx'], cycles: [], unresolved: [], unreachable: [], reverseDependencies: [], hubs: [], largeFiles: [], nominated: [],
  sourceCommit: 'abc1234', generatedAt: '2026-09-15T00:00:00.000Z',
  counts: { files: 1, attachments: 0, tags: 0, ghosts: 0, edges: { total: 0, dependency: 0 } },
};

const validBaseline = {
  schemaVersion: CODE_GRAPH_SCHEMA_VERSION, generatedAt: '2026-09-15T00:00:00.000Z', sourceCommit: 'abc1234',
  accepted: { cycles: [], unresolved: [], unreachable: [], reverseDependencies: [] },
};

describe('产物契约校验与唯一口径计数', () => {
  it('parseCodeGraphArtifact 接受合法产物并拒绝缺版/错版/残缺节点或边', () => {
    const ok = parseCodeGraphArtifact(validGraphArtifact);
    expect(ok.ok && ok.value.nodes).toHaveLength(1);

    const { schemaVersion: _d, ...legacy } = validGraphArtifact;
    const rMissing = parseCodeGraphArtifact(legacy);
    expect(!rMissing.ok && rMissing.reason).toContain('schemaVersion');

    const rMismatch = parseCodeGraphArtifact({ ...validGraphArtifact, schemaVersion: CODE_GRAPH_SCHEMA_VERSION + 99 });
    expect(!rMismatch.ok && rMismatch.reason).toContain('重跑');

    for (const bad of [{ ...validGraphArtifact, nodes: 'nope' }, { ...validGraphArtifact, nodes: [{ id: 'x' }] }, { ...validGraphArtifact, edges: [{ source: 'a' }] }]) {
      expect(parseCodeGraphArtifact(bad).ok).toBe(false);
    }
  });

  it('parseCodeGraphHealthArtifact 接受合法产物并拒绝缺 largeFiles/非法字段', () => {
    expect(parseCodeGraphHealthArtifact(validHealthArtifact).ok).toBe(true);
    const { largeFiles: _l, ...noLarge } = validHealthArtifact;
    const rLarge = parseCodeGraphHealthArtifact(noLarge);
    expect(!rLarge.ok && rLarge.reason).toContain('largeFiles');

    const { edges: _e, ...badCounts } = validHealthArtifact.counts;
    for (const bad of [
      { ...validHealthArtifact, unreachable: 'none' },
      { ...validHealthArtifact, unresolved: [{ specifier: './missing' }] },
      { ...validHealthArtifact, counts: badCounts },
    ]) {
      expect(parseCodeGraphHealthArtifact(bad).ok).toBe(false);
    }
  });

  it('parseArchitectureBaseline 校验合法与缺段/坏类型基线', () => {
    expect(parseArchitectureBaseline(validBaseline).ok).toBe(true);
    const { reverseDependencies: _r, ...badAccepted } = validBaseline.accepted;
    const rMissing = parseArchitectureBaseline({ ...validBaseline, accepted: badAccepted });
    expect(!rMissing.ok && rMissing.reason).toContain('reverseDependencies');
    expect(parseArchitectureBaseline({ ...validBaseline, accepted: { ...validBaseline.accepted, cycles: ['a → b'] } }).ok).toBe(false);
  });

  it('codeGraphCounts 分开统计依赖边与全部边', () => {
    const graph = buildCodeGraph({
      files: [
        { path: 'apps/web/src/a.ts', imports: [] },
        { path: 'apps/web/src/b.ts', imports: [{ specifier: './a', form: 'static', outcome: 'code', target: 'apps/web/src/a.ts' }] },
        { path: 'apps/web/src/style.css', imports: [] },
      ],
    });
    const counts = codeGraphCounts(graph);
    expect(counts).toEqual({ files: 2, attachments: 1, tags: 2, ghosts: 0, edges: { total: graph.edges.length, dependency: 1 } });
    expect(counts.edges.total).toBeGreaterThan(counts.edges.dependency);
  });
});
