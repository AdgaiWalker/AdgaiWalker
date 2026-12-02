import { describe, expect, it } from 'vitest';
import { resolveCodeSpecifier, type ResolveContext, type WorkspacePackage } from './code-resolve.js';

const SHARED: WorkspacePackage = { dir: 'packages/shared', entries: ['packages/shared/src/index.ts'] };
const ctxOf = (files: readonly string[], packages: ReadonlyArray<[string, WorkspacePackage]> = []): ResolveContext =>
  ({ files: new Set(files), workspacePackages: new Map(packages) });

describe('代码图谱模块解析', () => {
  const relFiles = [
    'packages/shared/src/index.ts',
    'packages/shared/src/errors.ts',
    'apps/web/src/components/graph/graph-view-model.ts',
    'apps/web/src/pages/GraphPage.tsx',
    'apps/web/src/components/index.ts',
    'apps/web/src/main.tsx',
    'apps/web/src/styles/walker.css',
    'content/support-config.json',
  ];

  it.each([
    ['./errors.js', 'packages/shared/src/index.ts', 'relative', 'code', 'packages/shared/src/errors.ts'],
    ['./graph-view-model', 'apps/web/src/components/graph/KnowledgeGraph.tsx', 'relative', 'code', 'apps/web/src/components/graph/graph-view-model.ts'],
    ['./pages/GraphPage', 'apps/web/src/App.tsx', 'relative', 'code', 'apps/web/src/pages/GraphPage.tsx'],
    ['./components', 'apps/web/src/App.tsx', 'relative', 'code', 'apps/web/src/components/index.ts'],
    ['../../../../content/support-config.json', 'apps/admin/src/api/architecture-api.ts', 'relative', 'attachment', 'content/support-config.json'],
    ['./styles/walker.css', 'apps/web/src/main.tsx', 'relative', 'attachment', 'apps/web/src/styles/walker.css'],
    ['./nope-not-here', 'apps/web/src/main.tsx', 'relative', 'unresolved', null],
    ['../../../../../../etc/passwd', 'apps/web/src/main.tsx', 'relative', 'unresolved', null],
  ] as const)('相对路径 %s from %s -> %s (%s)', (spec, from, kind, outcome, target) => {
    expect(resolveCodeSpecifier(spec, from, ctxOf(relFiles))).toMatchObject({ kind, outcome, target });
  });

  it('workspace 包解析、子路径回落与显式映射优先', () => {
    const subpaths = new Map([['./content-load', ['packages/shared/src/legacy/content-load.ts']]]);
    const files = ['apps/api/src/main.ts', 'packages/shared/src/index.ts', 'packages/shared/src/content-load.ts', 'packages/shared/src/legacy/content-load.ts'];
    const baseCtx = ctxOf(files, [['@walker/shared', SHARED]]);
    expect(resolveCodeSpecifier('@walker/shared', 'apps/api/src/main.ts', baseCtx)).toMatchObject({
      kind: 'workspace', outcome: 'code', target: 'packages/shared/src/index.ts',
    });
    expect(resolveCodeSpecifier('@walker/shared/content-load', 'apps/api/src/main.ts', baseCtx)).toMatchObject({
      outcome: 'code', target: 'packages/shared/src/content-load.ts',
    });
    const customCtx = ctxOf(files, [['@walker/shared', { ...SHARED, subpaths }]]);
    expect(resolveCodeSpecifier('@walker/shared/content-load', 'apps/api/src/main.ts', customCtx).target).toBe(
      'packages/shared/src/legacy/content-load.ts',
    );
    expect(resolveCodeSpecifier('@walker/nonexistent', 'apps/api/src/main.ts', baseCtx).outcome).toBe('unresolved');
    expect(resolveCodeSpecifier('@walker/shared/gone', 'apps/api/src/main.ts', baseCtx).outcome).toBe('unresolved');
  });

  it.each(['react', 'lucide-react', '@nestjs/common', 'node:fs', 'fs'])('外部包 %s 不建边', (specifier) => {
    expect(resolveCodeSpecifier(specifier, 'apps/web/src/main.tsx', ctxOf(['apps/web/src/main.tsx']))).toMatchObject({
      kind: 'external', outcome: 'external', target: null,
    });
  });
});
