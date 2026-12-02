import { describe, expect, it } from 'vitest';
import { buildCodeGraph, inspectCodeGraph, type CodeImport, type CodeSourceFile } from './code-graph.js';

const imp = (specifier: string, outcome: CodeImport['outcome'], target: string | null = null, form: CodeImport['form'] = 'static'): CodeImport =>
  ({ specifier, form, outcome, target });
const file = (path: string, imports: CodeImport[] = [], lines?: number): CodeSourceFile =>
  ({ path, created: '2026-01-01T00:00:00Z', imports, ...(lines === undefined ? {} : { lines }) });

describe('代码图谱体检（环、幽灵、死文件、反向依赖与风格）', () => {
  it('环依赖识别二元与三元环，单向不成环', () => {
    const cyc2 = buildCodeGraph({ files: [file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts')]), file('apps/web/src/b.ts', [imp('./a', 'code', 'apps/web/src/a.ts')])] });
    expect(inspectCodeGraph(cyc2, { entries: ['apps/web/src/a.ts'] }).cycles).toEqual([['apps/web/src/a.ts', 'apps/web/src/b.ts']]);

    const acyclic = buildCodeGraph({ files: [file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts')]), file('apps/web/src/b.ts')] });
    expect(inspectCodeGraph(acyclic, { entries: ['apps/web/src/a.ts'] }).cycles).toEqual([]);

    const cyc3 = buildCodeGraph({
      files: [
        file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts')]),
        file('apps/web/src/b.ts', [imp('./c', 'code', 'apps/web/src/c.ts')]),
        file('apps/web/src/c.ts', [imp('./a', 'code', 'apps/web/src/a.ts')]),
      ],
    });
    expect(inspectCodeGraph(cyc3, { entries: ['apps/web/src/a.ts'] }).cycles).toEqual([['apps/web/src/a.ts', 'apps/web/src/b.ts', 'apps/web/src/c.ts']]);
  });

  it('幽灵、入口不可达与反向依赖检测', () => {
    const ghostGraph = buildCodeGraph({
      files: [file('apps/web/src/a.ts', [imp('./nope', 'unresolved'), imp('@walker/gone', 'unresolved')]), file('apps/web/src/b.ts', [imp('./nope', 'unresolved')])],
    });
    expect(inspectCodeGraph(ghostGraph, { entries: [] }).unresolved).toEqual([
      { specifier: './nope', importers: ['apps/web/src/a.ts', 'apps/web/src/b.ts'] },
      { specifier: '@walker/gone', importers: ['apps/web/src/a.ts'] },
    ]);

    const reachGraph = buildCodeGraph({
      files: [
        file('apps/web/src/main.tsx', [imp('./app', 'code', 'apps/web/src/app.tsx'), imp('./lazy', 'code', 'apps/web/src/lazy.ts', 'dynamic')]),
        file('apps/web/src/app.tsx'), file('apps/web/src/lazy.ts'), file('apps/web/src/abandoned.ts'),
      ],
    });
    expect(inspectCodeGraph(reachGraph, { entries: ['apps/web/src/main.tsx'] })).toMatchObject({
      entries: ['apps/web/src/main.tsx'], unreachable: ['apps/web/src/abandoned.ts'], unresolved: [],
    });
    const missingEntry = inspectCodeGraph(buildCodeGraph({ files: [file('apps/web/src/only.ts')] }), { entries: ['apps/web/src/not-here.ts'] });
    expect([missingEntry.entries, missingEntry.unreachable]).toEqual([[], ['apps/web/src/only.ts']]);

    const revGraph = buildCodeGraph({
      files: [file('packages/shared/src/x.ts', [imp('../../apps/web/src/y', 'code', 'apps/web/src/y.ts')]), file('apps/web/src/y.ts')],
    });
    expect(inspectCodeGraph(revGraph, { entries: [] }).reverseDependencies).toEqual([{ from: 'packages/shared/src/x.ts', to: 'apps/web/src/y.ts' }]);

    const okDir = buildCodeGraph({ files: [file('apps/api/src/main.ts', [imp('@walker/shared', 'code', 'packages/shared/src/index.ts')]), file('packages/shared/src/index.ts')] });
    expect(inspectCodeGraph(okDir, { entries: ['apps/api/src/main.ts'] }).reverseDependencies).toEqual([]);
  });

  it('风格项与确定性结果', () => {
    const hubGraph = buildCodeGraph({
      files: [file('apps/web/src/hub.ts'), file('apps/web/src/a.ts', [imp('./hub', 'code', 'apps/web/src/hub.ts')]), file('apps/web/src/b.ts', [imp('./hub', 'code', 'apps/web/src/hub.ts')]), file('apps/web/src/leaf.ts')],
    });
    expect(inspectCodeGraph(hubGraph, { entries: [], hubLimit: 2 }).hubs).toEqual([
      { path: 'apps/web/src/hub.ts', linkDegree: 2 }, { path: 'apps/web/src/a.ts', linkDegree: 1 },
    ]);

    const sizeGraph = buildCodeGraph({
      files: [file('apps/web/src/big.ts', [], 900), file('apps/web/src/exact.ts', [], 500), file('apps/web/src/small.ts', [], 499), file('apps/web/src/unknown.ts')],
    });
    expect(inspectCodeGraph(sizeGraph, { entries: [] }).largeFiles).toEqual([
      { path: 'apps/web/src/big.ts', lines: 900 }, { path: 'apps/web/src/exact.ts', lines: 500 },
    ]);

    const detGraph = buildCodeGraph({ files: [file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts'), imp('./nope', 'unresolved')]), file('apps/web/src/b.ts', [imp('./a', 'code', 'apps/web/src/a.ts')])] });
    expect(JSON.stringify(inspectCodeGraph(detGraph, { entries: ['apps/web/src/a.ts'] }))).toBe(
      JSON.stringify(inspectCodeGraph(detGraph, { entries: ['apps/web/src/a.ts'] })),
    );
  });
});
