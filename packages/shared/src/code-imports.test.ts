import { describe, expect, it } from 'vitest';
import { parseCodeFile } from './code-imports.js';

const parse = (source: string, fileName = 'apps/web/src/sample.ts') => parseCodeFile(source, fileName);

describe('语法层引用抽取', () => {
  it('覆盖静态 import、import type、export-from 与类型位置 import()', () => {
    expect(parse(`import a from 'react'; import { b } from './b'; import * as c from '../c'; import 'normalize.css';`).imports.map((e) => e.specifier))
      .toEqual(['react', './b', '../c', 'normalize.css']);
    expect(parse(`import type { GraphNode } from './graph.js';`).imports).toEqual([{ specifier: './graph.js', form: 'static' }]);
    expect(parse(`export * from './errors.js'; export { a } from './a'; export type { B } from './b'; export * as ns from './ns'; export const local = 1;`).imports.map((e) => e.specifier))
      .toEqual(['./errors.js', './a', './b', './ns']);

    const typeImport = parse(`export const providers = [{ useFactory: (c: import('./config/config.port').AppConfigPort) => c }];`);
    expect(typeImport.imports).toEqual([{ specifier: './config/config.port', form: 'static' }]);
    expect(typeImport.pathLikeStrings).toEqual([]);
  });

  it('区分动态 import()、忽略非常量动态导入与普通 new URL，收集 import.meta.url 资源', () => {
    expect(parse(`const mod = await import('./heavy.js');`).imports).toEqual([{ specifier: './heavy.js', form: 'dynamic' }]);
    expect(parse(`const a = await import(\`./locale/\${lang}.js\`); const b = require(pkgName);`).imports).toEqual([]);

    const worker = parse(`this.worker = new Worker(new URL('./graph.worker.ts', import.meta.url), { type: 'module' });`);
    expect(worker.assetRefs).toEqual(['./graph.worker.ts']);
    expect(worker.imports).toEqual([]);
    expect(parse(`new URL('https://example.com/x'); new URL('./x', location.href); new Map();`).assetRefs).toEqual([]);
  });

  it('收集路径字符串并去重，屏蔽注释/非路径与 import 说明符本身', () => {
    const pathRes = parse(`runOrExit('pnpm', ['exec', 'tsx', 'scripts/prerender-web.ts']); const css = './styles/walker.css';`);
    expect(pathRes.pathLikeStrings).toEqual(['scripts/prerender-web.ts', './styles/walker.css']);
    expect(parse(`const label = '关系图谱'; runOrExit('pnpm', ['--filter', '@walker/web', 'build']); const dir = 'apps/web/dist';`).pathLikeStrings).toEqual([]);
    expect(parse(`const a = 'scripts/x.ts'; const b = 'scripts/x.ts';`).pathLikeStrings).toEqual(['scripts/x.ts']);
    expect(parse(`// import x from './fake';\n/* const y = 'scripts/fake.ts'; */\nconst real = 1;`)).toMatchObject({ imports: [], pathLikeStrings: [] });

    const noLeak = parse(`import { x } from './neighbour'; import type { Y } from '../up/y.js'; export * from './re-export'; const lazy = await import('./lazy');`);
    expect(noLeak.imports).toHaveLength(4);
    expect(noLeak.pathLikeStrings).toEqual([]);
  });

  it('支持 TSX 语法且无引用文件返回空表', () => {
    expect(parseCodeFile(`import { useState } from 'react';\nexport const C = () => <div a={1} />;`, 'apps/web/src/C.tsx').imports)
      .toEqual([{ specifier: 'react', form: 'static' }]);
    expect(parseCodeFile('const a = 1;', 'scripts/plain.ts')).toEqual({ imports: [], assetRefs: [], pathLikeStrings: [] });
  });
});
