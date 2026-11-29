/**
 * 代码图谱抽取 —— **gen 与门禁共用的唯一实现**（两个调用方，一份口径）。
 *
 * 工作区扫描与入口发现已拆入 `code-workspace.ts`，本文件专注抽取图谱与落产物。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CODE_GRAPH_SCHEMA_VERSION,
  codeGraphCounts,
  type CodeGraphArtifact,
  type CodeGraphHealthArtifact,
} from '../../packages/shared/src/code-artifact';
import {
  buildCodeGraph,
  inspectCodeGraph,
  type CodeGraph,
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
  toRepoPath,
  workspaceDirs,
} from './code-workspace';
import { loadRepoCreatedDates, readRepoHeadCommit } from './git-created';
import { writeJsonIfChanged } from './json-artifact';
import {
  codeGraphHealthJsonPath,
  codeGraphJsonPath,
  repoRoot,
} from './paths';

/** 行数。末行没有换行也算一行 */
function countLines(text: string): number {
  let total = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) total += 1;
  }
  return text.length > 0 && !text.endsWith('\n') ? total + 1 : total;
}

export type CodeExtraction = {
  graph: CodeGraph;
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

  const artifactPaths = new Set([
    toRepoPath(codeGraphJsonPath),
    toRepoPath(codeGraphHealthJsonPath),
  ]);
  const roots = scanRoots(dirs);
  const scanned = allFiles
    .filter((file) => roots.some((root) => file.startsWith(`${root}/`)))
    .filter((file) => !DECLARATION.test(file) && !artifactPaths.has(file))
    .sort();

  const createdDates = loadRepoCreatedDates(roots);
  const namedRefs: Array<{ from: string; text: string }> = [];

  let importStatements = 0;
  let external = 0;
  const files: CodeSourceFile[] = [];

  for (const file of scanned) {
    const source = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    const lines = countLines(source);
    if (!CODE_SOURCE.test(file)) {
      files.push({ path: file, created: createdDates.get(file) ?? '', lines, imports: [] });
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
    files.push({ path: file, created: createdDates.get(file) ?? '', lines, imports });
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

  const graph = buildCodeGraph({ files, now: new Date().toISOString() });
  const health = inspectCodeGraph(graph, {
    entries: [...entries].sort(),
    nominations,
  });

  return {
    graph,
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

/** 写出两份产物；内容未变则不重写（保持 git 干净，与 graph.json 同一处理） */
export function writeCodeGraphArtifacts(extraction: CodeExtraction): {
  graphWritten: boolean;
  healthWritten: boolean;
} {
  const { graph, health, sourceCommit: commit } = extraction;
  const graphArtifact: CodeGraphArtifact = {
    schemaVersion: CODE_GRAPH_SCHEMA_VERSION,
    ...graph,
  };
  const healthArtifact: CodeGraphHealthArtifact = {
    ...health,
    schemaVersion: CODE_GRAPH_SCHEMA_VERSION,
    sourceCommit: commit,
    generatedAt: new Date().toISOString(),
    counts: codeGraphCounts(graph),
  };

  return {
    graphWritten: writeJsonIfChanged(
      codeGraphJsonPath,
      graphArtifact,
      (value) => {
        const { schemaVersion, nodes, edges } = value as CodeGraphArtifact;
        return { schemaVersion, nodes, edges };
      },
      { trailingNewline: true },
    ),
    healthWritten: writeJsonIfChanged(
      codeGraphHealthJsonPath,
      healthArtifact,
      (value) => {
        const { generatedAt: _ignored, ...rest } = value as CodeGraphHealthArtifact;
        return rest;
      },
      { trailingNewline: true },
    ),
  };
}
