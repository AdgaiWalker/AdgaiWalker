import { describe, expect, it } from 'vitest';
import { buildCodeGraph, type CodeGraph, type CodeImport, type CodeSourceFile } from './code-graph.js';

const imp = (specifier: string, outcome: CodeImport['outcome'], target: string | null = null, form: CodeImport['form'] = 'static'): CodeImport =>
  ({ specifier, form, outcome, target });
const file = (path: string, imports: CodeImport[] = [], created = '2026-01-01T00:00:00Z'): CodeSourceFile =>
  ({ path, created, imports });
const byId = (graph: CodeGraph, id: string) => graph.nodes.find((n) => n.id === id);
const deps = (graph: CodeGraph) => graph.edges.filter((e) => e.kind !== 'tag');

describe('代码图谱构建与口径', () => {
  it('生成 note、attachment、ghost 节点并忽略外部包与重名消歧', () => {
    const graph = buildCodeGraph({
      files: [
        file('apps/web/src/App.tsx'),
        file('apps/web/src/main.tsx', [
          imp('./styles/walker.css', 'attachment', 'apps/web/src/styles/walker.css'),
          imp('./nope', 'unresolved'),
          imp('react', 'external'),
          imp('node:fs', 'external'),
        ]),
        file('apps/web/src/styles/walker.css'),
      ],
      now: '2026-09-14T00:00:00Z',
    });
    expect(byId(graph, 'note:apps/web/src/App.tsx')).toMatchObject({ kind: 'note', path: 'apps/web/src/App.tsx', label: 'App', app: 'apps/web', created: '2026-01-01T00:00:00Z' });
    expect(byId(graph, 'attachment:apps/web/src/styles/walker.css')).toMatchObject({ kind: 'attachment', label: 'walker.css' });
    expect(byId(graph, 'ghost:./nope')).toMatchObject({ kind: 'ghost', specifier: './nope' });
    expect(deps(graph)).toEqual([
      { source: 'note:apps/web/src/main.tsx', target: 'attachment:apps/web/src/styles/walker.css', kind: 'attachment' },
      { source: 'note:apps/web/src/main.tsx', target: 'ghost:./nope', kind: 'link' },
    ]);
    const extOnly = buildCodeGraph({ files: [file('apps/web/src/main.tsx', [imp('react', 'external'), imp('node:fs', 'external')])] });
    expect(extOnly.nodes.filter((n) => n.kind === 'ghost')).toHaveLength(0);
    expect(deps(extOnly)).toHaveLength(0);

    const dup = buildCodeGraph({ files: [file('packages/shared/src/index.ts'), file('apps/web/src/index.ts')] });
    expect(byId(dup, 'note:packages/shared/src/index.ts')?.label).toBe('packages/shared/src/index');
    expect(byId(dup, 'note:apps/web/src/index.ts')?.label).toBe('apps/web/src/index');

    const uniq = buildCodeGraph({ files: [file('apps/web/src/App.tsx'), file('apps/api/src/main.ts')] });
    expect([byId(uniq, 'note:apps/web/src/App.tsx')?.label, byId(uniq, 'note:apps/api/src/main.ts')?.label]).toEqual(['App', 'main']);
  });

  it('静态/动态导入边、去重、无自环与类型 tag 节点', () => {
    const graph = buildCodeGraph({
      files: [
        file('apps/web/src/a.tsx', [
          imp('./b', 'code', 'apps/web/src/b.ts'),
          imp('./b.js', 'code', 'apps/web/src/b.ts'),
          imp('./c', 'code', 'apps/web/src/c.ts', 'dynamic'),
          imp('./a', 'code', 'apps/web/src/a.tsx'),
          imp('./x.css', 'attachment', 'apps/web/src/x.css'),
        ]),
        file('apps/web/src/b.ts'),
        file('apps/web/src/c.ts'),
        file('apps/web/src/x.css'),
      ],
    });
    expect(deps(graph)).toEqual(expect.arrayContaining([
      { source: 'note:apps/web/src/a.tsx', target: 'note:apps/web/src/b.ts', kind: 'link' },
      { source: 'note:apps/web/src/a.tsx', target: 'note:apps/web/src/c.ts', kind: 'embed' },
      { source: 'note:apps/web/src/a.tsx', target: 'attachment:apps/web/src/x.css', kind: 'attachment' },
    ]));
    expect(deps(graph)).toHaveLength(3);
    expect(byId(graph, 'tag:.tsx')?.kind).toBe('tag');
    expect(graph.edges).toContainEqual({ source: 'attachment:apps/web/src/x.css', target: 'tag:.css', kind: 'tag' });
  });

  it('度数口径（linkDegree 不含标签边）与确定性产物', () => {
    const graph = buildCodeGraph({
      files: [
        file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts'), imp('./x.css', 'attachment', 'apps/web/src/x.css')]),
        file('apps/web/src/b.ts'),
        file('apps/web/src/x.css'),
      ],
      seed: 7, now: '2026-09-14T00:00:00Z',
    });
    expect(byId(graph, 'note:apps/web/src/a.ts')).toMatchObject({ inDegree: 0, outDegree: 3, totalDegree: 3, linkDegree: 2 });
    expect(byId(graph, 'note:apps/web/src/b.ts')).toMatchObject({ inDegree: 1, outDegree: 1, totalDegree: 2, linkDegree: 1 });
    expect(byId(graph, 'attachment:apps/web/src/x.css')).toMatchObject({ inDegree: 1, outDegree: 1, totalDegree: 2, linkDegree: 1 });
    expect(byId(graph, 'tag:.ts')).toMatchObject({ inDegree: 2, outDegree: 0, totalDegree: 2, linkDegree: 0 });
    expect([graph.seed, graph.generatedAt]).toEqual([7, '2026-09-14T00:00:00Z']);

    const build = () => buildCodeGraph({
      now: '2026-09-22T00:00:00.000Z',
      files: [file('apps/web/src/b.ts'), file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts')]), file('apps/web/src/b.ts')],
    });
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));

    const lonely = buildCodeGraph({ files: [file('scripts/standalone.ts'), file('apps/web/src/a.ts')] });
    expect(byId(lonely, 'note:scripts/standalone.ts')).toBeDefined();
    expect(deps(lonely)).toHaveLength(0);
    expect(lonely.edges.every((e) => e.kind === 'tag')).toBe(true);
  });
});
