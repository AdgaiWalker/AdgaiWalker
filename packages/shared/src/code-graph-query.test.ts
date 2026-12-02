import { describe, expect, it } from 'vitest';
import { buildCodeGraph, type CodeImport, type CodeSourceFile } from './code-graph.js';
import { codeImpact, codeNeighbors, matchCodeFile } from './code-graph-query.js';

const imp = (specifier: string, outcome: CodeImport['outcome'], target: string | null = null, form: CodeImport['form'] = 'static'): CodeImport =>
  ({ specifier, form, outcome, target });
const link = (s: string, t: string): CodeImport => imp(s, 'code', t);
const dyn = (s: string, t: string): CodeImport => imp(s, 'code', t, 'dynamic');
const file = (path: string, imports: CodeImport[] = []): CodeSourceFile => ({ path, created: '2026-01-01T00:00:00Z', imports });

function fixture() {
  const p = {
    a: 'apps/web/src/a.ts', b: 'apps/web/src/b.ts', c: 'apps/web/src/c.ts',
    d: 'apps/api/src/d.ts', e: 'apps/web/src/e.ts', css: 'apps/web/src/x.css',
  };
  const graph = buildCodeGraph({
    files: [
      file(p.a, [link('./b', p.b), dyn('./c', p.c), imp('./x.css', 'attachment', p.css)]),
      file(p.b, [link('./c', p.c)]),
      file(p.c),
      file(p.d, [link('@walker/shared', p.b)]),
      file(p.e, [link('./a', p.a)]),
      file(p.css),
    ],
  });
  return { graph, p };
}

describe('代码图谱指称、邻域与影响面', () => {
  it('matchCodeFile 精确/后缀/归一化命中、歧义拒绝猜、未知返回 not-found', () => {
    const { graph, p } = fixture();
    for (const q of [p.b, `note:${p.b}`]) expect(matchCodeFile(graph, q)).toMatchObject({ found: true, path: p.b });
    expect(matchCodeFile(graph, 'd.ts')).toMatchObject({ found: true, path: p.d });
    expect(matchCodeFile(graph, 'src/c.ts')).toMatchObject({ found: true, path: p.c });
    expect(matchCodeFile(graph, './apps/web/src/a.ts')).toMatchObject({ path: p.a });
    expect(matchCodeFile(graph, 'apps\\web\\src\\a.ts')).toMatchObject({ path: p.a });
    for (const q of ['nope.ts', '   ']) {
      expect(matchCodeFile(graph, q)).toEqual({ found: false, reason: 'not-found', candidates: [] });
    }
    const amb = buildCodeGraph({ files: [file('apps/web/src/index.ts'), file('packages/shared/src/index.ts')] });
    expect(matchCodeFile(amb, 'index.ts')).toEqual({
      found: false, reason: 'ambiguous', candidates: ['apps/web/src/index.ts', 'packages/shared/src/index.ts'],
    });
  });

  it('codeNeighbors 按 out/in 展开且不含附件边，深度夹在 1–10', () => {
    const { graph, p } = fixture();
    const out = codeNeighbors(graph, `note:${p.a}`, { direction: 'out' });
    expect(out.paths).toEqual([p.b, p.c]);
    expect(out.edges).toEqual(expect.arrayContaining([{ from: p.a, to: p.b, kind: 'link' }, { from: p.a, to: p.c, kind: 'embed' }]));
    expect(out.edges.some((e) => e.to === p.css)).toBe(false);

    const intoC = codeNeighbors(graph, `note:${p.c}`, { direction: 'in' });
    expect(intoC.paths).toEqual([p.a, p.b]);
    expect(intoC.edges).toEqual(expect.arrayContaining([{ from: p.a, to: p.c, kind: 'embed' }, { from: p.b, to: p.c, kind: 'link' }]));

    expect(codeNeighbors(graph, `note:${p.b}`, { direction: 'in', depth: 1 }).paths).toEqual([p.d, p.a]);
    expect(codeNeighbors(graph, `note:${p.b}`, { direction: 'in', depth: 2 }).paths).toEqual([p.d, p.a, p.e]);
    expect(codeNeighbors(graph, `note:${p.b}`, { direction: 'in', depth: 99 }).depth).toBe(10);
    expect(codeNeighbors(graph, 'note:不存在.ts').paths).toEqual([]);
  });

  it('codeImpact 区分直接/间接/工作区统计，环路收敛，未知中心返回空', () => {
    const { graph, p } = fixture();
    expect(codeImpact(graph, `note:${p.b}`)).toMatchObject({
      direct: [p.d, p.a], transitive: [p.e], byApp: [{ app: 'apps/web', count: 2 }, { app: 'apps/api', count: 1 }],
    });
    const impC = codeImpact(graph, `note:${p.c}`);
    expect(impC.direct).toEqual([p.a, p.b]);
    expect(impC.transitive).toEqual([p.d, p.e]);
    expect([...impC.direct, ...impC.transitive]).not.toContain(p.c);
    expect(codeImpact(graph, `note:${p.e}`)).toMatchObject({ center: p.e, direct: [], transitive: [], byApp: [] });
    expect(codeImpact(graph, 'note:nope.ts')).toEqual({ center: '', depth: 5, direct: [], transitive: [], byApp: [] });

    const cyc = buildCodeGraph({
      files: [file('apps/web/src/a.ts', [link('./b', 'apps/web/src/b.ts')]), file('apps/web/src/b.ts', [link('./a', 'apps/web/src/a.ts')])],
    });
    expect(codeImpact(cyc, 'note:apps/web/src/a.ts')).toMatchObject({ direct: ['apps/web/src/b.ts'], transitive: [] });
  });
});
