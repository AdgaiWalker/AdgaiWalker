import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { CODE_GRAPH_SCHEMA_VERSION, buildCodeGraph, type CodeGraph, type CodeSourceFile } from '@walker/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { CodeGraphService, IMPACT_LIST_LIMIT, type CodeGraphConfig } from './code-graph.js';

const dir = mkdtempSync(path.join(tmpdir(), 'walker-codegraph-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const [A, B, C, D, E] = ['apps/web/src/a.ts', 'apps/web/src/b.ts', 'apps/web/src/c.ts', 'apps/api/src/d.ts', 'apps/web/src/e.ts'];
const link = (specifier: string, target: string) => ({ specifier, form: 'static' as const, outcome: 'code' as const, target });

const healthFixture = {
  schemaVersion: CODE_GRAPH_SCHEMA_VERSION, entries: [A], cycles: [[A, B]],
  unresolved: [{ specifier: './gone', importers: [A] }], unreachable: [C, D],
  reverseDependencies: [{ from: 'packages/shared/src/x.ts', to: A }],
  hubs: [{ path: B, linkDegree: 9 }], largeFiles: [{ path: B, lines: 800 }], nominated: [{ path: C, nominatedBy: [D] }],
  sourceCommit: 'abc1234', generatedAt: '2026-09-15T00:00:00.000Z',
  counts: { files: 5, attachments: 0, tags: 1, ghosts: 1, edges: { total: 5, dependency: 4 } },
};

function withArtifacts(options: { health?: boolean | object; graph?: unknown } = {}): CodeGraphConfig {
  const graphFile = path.join(dir, `codegraph-${Math.random().toString(36).slice(2)}.json`);
  const healthFile = path.join(dir, `codegraph-health-${Math.random().toString(36).slice(2)}.json`);
  const defaultGraph: CodeGraph = buildCodeGraph({
    files: [
      { path: A, created: '', lines: 10, imports: [link('./b', B)] },
      { path: B, created: '', lines: 20, imports: [link('./c', C)] },
      { path: C, created: '', lines: 30, imports: [] },
      { path: D, created: '', lines: 40, imports: [link('@walker/shared', B)] },
      { path: E, created: '', lines: 50, imports: [link('./a', A)] },
    ],
    now: '2026-01-01T00:00:00Z',
  });
  writeFileSync(graphFile, JSON.stringify({ schemaVersion: CODE_GRAPH_SCHEMA_VERSION, ...(options.graph ?? defaultGraph) }));
  if (options.health !== false) {
    writeFileSync(healthFile, JSON.stringify(options.health === undefined || options.health === true ? healthFixture : options.health));
  }
  return { codeGraphPath: graphFile, healthPath: healthFile };
}

const load = (config = withArtifacts()) => new CodeGraphService(new Context(), config);

describe('CodeGraphService（产物读取与图查询）', () => {
  it('坏图产物启动报错；缺/旧体检产物只降级健康查询', () => {
    expect(() => load(withArtifacts({ graph: { nodes: [] } }))).toThrow(/codegraph\.json/);
    const noHealth = load(withArtifacts({ health: false }));
    expect(noHealth.healthSummary()).toMatchObject({ error: 'health-unavailable' });
    expect(noHealth.dependents('c.ts')).toMatchObject({ files: [B] });

    const { largeFiles: _dropped, ...legacy } = healthFixture;
    expect(load(withArtifacts({ health: legacy })).healthSummary()).toMatchObject({ error: 'health-unavailable' });
  });

  it('dependencies 与 dependents 方向相反且支持深度展开', () => {
    const svc = load();
    expect(svc.dependencies('a.ts')).toMatchObject({
      file: { path: A, app: 'apps/web', lines: 10 }, files: [B], edges: [{ from: A, to: B, kind: 'link' }], direction: 'out',
    });
    expect(svc.dependencies(A, 2)).toMatchObject({ files: [B, C] });
    expect(svc.dependents('b.ts')).toMatchObject({ files: [D, A], direction: 'in' });
    expect(svc.dependencies('b.ts')).toMatchObject({ files: [C] });
  });

  it('impact 分开直接/间接依赖与按工作区计数，超限截断如实回报总量', () => {
    expect(load().impact('b.ts')).toMatchObject({
      center: B, direct: [D, A], transitive: [E], byApp: [{ app: 'apps/web', count: 2 }, { app: 'apps/api', count: 1 }],
    });

    const middle = 'apps/web/src/middle.ts';
    const leaves = 61;
    const files: CodeSourceFile[] = [
      { path: 'apps/web/src/hub.ts', created: '', imports: [] },
      { path: middle, created: '', imports: [link('./hub', 'apps/web/src/hub.ts')] },
      ...Array.from({ length: leaves }, (_, i) => ({
        path: `apps/web/src/leaf-${String(i).padStart(3, '0')}.ts`, created: '', imports: [link('../middle', middle)],
      })),
    ];
    const capped = load(withArtifacts({ graph: buildCodeGraph({ files, now: '2026-01-01T00:00:00Z' }) })).impact('hub.ts');
    if ('error' in capped) throw new Error(capped.hint);
    expect(capped).toMatchObject({ direct: [middle], transitiveTotal: leaves, truncated: true, byApp: [{ app: 'apps/web', count: leaves + 1 }] });
    expect(capped.transitive).toHaveLength(IMPACT_LIST_LIMIT);
  });

  it('healthSummary 汇总硬伤/风格项；未知或歧义路径返回结构化错误', () => {
    expect(load().healthSummary()).toMatchObject({
      hard: { cycles: 1, unresolved: 1, unreachable: 2, reverseDependencies: 1 },
      style: { largeFiles: 1, topHubs: [{ path: B, linkDegree: 9 }], nominated: 1 },
      sourceCommit: 'abc1234',
      counts: { files: 5, edges: { dependency: 4 } },
    });

    const missing = load().dependencies('definitely-missing.ts');
    expect(missing).toMatchObject({ error: 'not-found', query: 'definitely-missing.ts' });
    if ('error' in missing) expect(missing.hint).toContain('pnpm code:gen');

    const ambGraph = buildCodeGraph({ files: [{ path: 'apps/web/src/index.ts', created: '', imports: [] }, { path: 'packages/shared/src/index.ts', created: '', imports: [] }] });
    expect(load(withArtifacts({ graph: ambGraph })).dependents('index.ts')).toMatchObject({
      error: 'ambiguous', candidates: ['apps/web/src/index.ts', 'packages/shared/src/index.ts'],
    });
  });
});
