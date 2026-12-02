/**
 * 代码图谱抽取 —— 架构体检门禁（`verify:architecture`）的抽取实现。
 *
 * 工作区扫描与入口发现已拆入 `code-workspace.ts`，本文件专注抽取图谱与运行健康检查。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCodeGraph,
  inspectCodeGraph,
  type CodeGraphHealth,
  type CodeImport,
  type CodeSourceFile,
} from '../../packages/shared/src/code-graph';
import { parseCodeFile } from '../../packages/shared/src/code-imports';
import { resolveCodeSpecifier } from '../../packages/shared/src/code-resolve';
import {
  CODE_SOURCE,
  DECLARATION,
  TEST_FILE,
  collectEntries,
  listRepoFiles,
  resolveContext,
  scanRoots,
  workspaceDirs,
} from './code-workspace';
import { readRepoHeadCommit } from './git-created';
import { repoRoot } from './paths';

/** 行数。末行没有换行也算一行 */
function countLines(text: string): number {
  let total = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) total += 1;
  }
  return text.length > 0 && !text.endsWith('\n') ? total + 1 : total;
}

export type CodeExtraction = {
  health: CodeGraphHealth;
  sourceCommit: string;
  stats: {
    scanned: number;
    resolveTargets: number;
    importStatements: number;
    external: number;
    entries: number;
  };
};

/** 抽取整张代码图谱与体检结果 */
export function extractCodeGraph(): CodeExtraction {
  const dirs = workspaceDirs();
  const allFiles = listRepoFiles();
  const context = resolveContext(allFiles, dirs);
  const allFileSet = new Set(allFiles);

  const roots = scanRoots(dirs);
  const scanned = allFiles
    .filter((file) => roots.some((root) => file.startsWith(`${root}/`)))
    .filter((file) => !DECLARATION.test(file))
    .sort();

  const namedRefs: Array<{ from: string; text: string }> = [];

  let importStatements = 0;
  let external = 0;
  const files: CodeSourceFile[] = [];

  for (const file of scanned) {
    const source = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    const lines = countLines(source);
    if (!CODE_SOURCE.test(file)) {
      files.push({ path: file, lines, imports: [] });
      continue;
    }
    const parsed = parseCodeFile(source, file);
    const imports: CodeImport[] = [];
    const specifiers = [
      ...parsed.imports,
      ...parsed.assetRefs.map((specifier) => ({ specifier, form: 'static' as const })),
    ];
    for (const { specifier, form } of specifiers) {
      importStatements += 1;
      const resolved = resolveCodeSpecifier(specifier, file, context);
      if (resolved.outcome === 'external') {
        external += 1;
        continue;
      }
      imports.push({
        specifier,
        form,
        outcome: resolved.outcome,
        target: resolved.target,
      });
    }
    if (!TEST_FILE.test(file)) {
      for (const text of parsed.pathLikeStrings) namedRefs.push({ from: file, text });
    }
    files.push({ path: file, lines, imports });
  }

  const entries = collectEntries(allFileSet, context, dirs);
  const nominatedBy = new Map<string, Set<string>>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const { from, text } of namedRefs) {
      const target = allFileSet.has(text)
        ? text
        : resolveCodeSpecifier(text, from, context).target;
      if (!target || !allFileSet.has(target) || !CODE_SOURCE.test(target)) continue;
      if (entries.has(from)) {
        if (!entries.has(target)) {
          entries.add(target);
          changed = true;
        }
      } else if (!entries.has(target)) {
        (nominatedBy.get(target) ?? nominatedBy.set(target, new Set()).get(target)!).add(from);
      }
    }
  }
  const nominations = new Map<string, string[]>();
  for (const [target, by] of nominatedBy) nominations.set(target, [...by]);

  const graph = buildCodeGraph({ files });
  const health = inspectCodeGraph(graph, {
    entries: [...entries].sort(),
    nominations,
  });

  return {
    health,
    sourceCommit: readRepoHeadCommit() ?? '',
    stats: {
      scanned: scanned.length,
      resolveTargets: allFiles.length,
      importStatements,
      external,
      entries: health.entries.length,
    },
  };
}
