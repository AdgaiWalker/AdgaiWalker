import { describe, expect, it } from 'vitest';
import { buildCodeGraph, type CodeGraph, type CodeImport, type CodeSourceFile } from './code-graph.js';

const imp = (specifier: string, outcome: CodeImport['outcome'], target: string | null = null, form: CodeImport['form'] = 'static'): CodeImport =>
  ({ specifier, form, outcome, target });
const file = (path: string, imports: CodeImport[] = []): CodeSourceFile => ({ path, imports });
const byId = (graph: CodeGraph, id: string) => graph.nodes.find((n) => n.id === id);

describe('代码图谱构建与口径', () => {
  it('生成 note、attachment、ghost 节点并忽略外部包', () => {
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
    });
    expect(byId(graph, 'note:apps/web/src/App.tsx')).toMatchObject({ kind: 'note', path: 'apps/web/src/App.tsx' });
    expect(byId(graph, 'attachment:apps/web/src/styles/walker.css')).toMatchObject({ kind: 'attachment', path: 'apps/web/src/styles/walker.css' });
    expect(byId(graph, 'ghost:./nope')).toMatchObject({ kind: 'ghost', specifier: './nope' });
    expect(graph.edges).toEqual([
      { source: 'note:apps/web/src/main.tsx', target: 'attachment:apps/web/src/styles/walker.css', kind: 'attachment' },
      { source: 'note:apps/web/src/main.tsx', target: 'ghost:./nope', kind: 'link' },
    ]);
    const extOnly = buildCodeGraph({ files: [file('apps/web/src/main.tsx', [imp('react', 'external'), imp('node:fs', 'external')])] });
    expect(extOnly.nodes.filter((n) => n.kind === 'ghost')).toHaveLength(0);
    expect(extOnly.edges).toHaveLength(0);
  });

  it('静态/动态导入边、去重、无自环，且不产出 tag 节点', () => {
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
    expect(graph.edges).toEqual(expect.arrayContaining([
      { source: 'note:apps/web/src/a.tsx', target: 'note:apps/web/src/b.ts', kind: 'link' },
      { source: 'note:apps/web/src/a.tsx', target: 'note:apps/web/src/c.ts', kind: 'embed' },
      { source: 'note:apps/web/src/a.tsx', target: 'attachment:apps/web/src/x.css', kind: 'attachment' },
    ]));
    expect(graph.edges).toHaveLength(3);
    expect(graph.nodes.every((n) => n.kind === 'note' || n.kind === 'attachment' || n.kind === 'ghost')).toBe(true);
  });

  it('linkDegree 与确定性产物', () => {
    const graph = buildCodeGraph({
      files: [
        file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts'), imp('./x.css', 'attachment', 'apps/web/src/x.css')]),
        file('apps/web/src/b.ts'),
        file('apps/web/src/x.css'),
      ],
    });
    expect(byId(graph, 'note:apps/web/src/a.ts')?.linkDegree).toBe(2);
    expect(byId(graph, 'note:apps/web/src/b.ts')?.linkDegree).toBe(1);
    expect(byId(graph, 'attachment:apps/web/src/x.css')?.linkDegree).toBe(1);

    const build = () => buildCodeGraph({
      files: [file('apps/web/src/b.ts'), file('apps/web/src/a.ts', [imp('./b', 'code', 'apps/web/src/b.ts')]), file('apps/web/src/b.ts')],
    });
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));

    const lonely = buildCodeGraph({ files: [file('scripts/standalone.ts'), file('apps/web/src/a.ts')] });
    expect(byId(lonely, 'note:scripts/standalone.ts')).toBeDefined();
    expect(lonely.edges).toHaveLength(0);
  });
});
