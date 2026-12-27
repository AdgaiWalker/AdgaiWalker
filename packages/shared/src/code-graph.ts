/**
 * 代码架构图谱数据类型、阈值与纯函数构建（无 IO），服务于 verify:architecture 体检。
 */
import type { ResolutionOutcome } from './code-resolve.js';
import { attachmentNodeId, ghostNodeId, noteNodeId } from './graph-types.js';

export type CodeNodeKind = 'note' | 'ghost' | 'attachment';
export type CodeEdgeKind = 'link' | 'embed' | 'attachment';

export type CodeImport = {
  specifier: string;
  form: 'static' | 'dynamic';
  outcome: ResolutionOutcome;
  target: string | null;
};

export type CodeSourceFile = {
  path: string;
  lines?: number;
  imports?: readonly CodeImport[];
};

export type CodeFileNode = {
  id: string;
  kind: 'note';
  path: string;
  lines: number;
  linkDegree: number;
};

export type CodeAttachmentNode = {
  id: string;
  kind: 'attachment';
  path: string;
  lines: number;
  linkDegree: number;
};

export type CodeGhostNode = {
  id: string;
  kind: 'ghost';
  specifier: string;
  linkDegree: number;
};

export type CodeGraphNode = CodeFileNode | CodeAttachmentNode | CodeGhostNode;
export type CodeGraphEdge = { source: string; target: string; kind: CodeEdgeKind };

export type CodeGraph = {
  nodes: CodeGraphNode[];
  edges: CodeGraphEdge[];
};

export type CodeGraphInput = {
  files: readonly CodeSourceFile[];
};

export type CodeGraphHealth = {
  entries: string[];
  cycles: string[][];
  unresolved: Array<{ specifier: string; importers: string[] }>;
  unreachable: string[];
  reverseDependencies: Array<{ from: string; to: string }>;
  hubs: Array<{ path: string; linkDegree: number }>;
  largeFiles: Array<{ path: string; lines: number }>;
  nominated: Array<{ path: string; nominatedBy: string[] }>;
};

export const LARGE_FILE_LINES = 500;

export type CodeHealthOptions = {
  entries: readonly string[];
  hubLimit?: number;
  largeFileLines?: number;
  nominations?: ReadonlyMap<string, readonly string[]>;
};

const CODE_EXTENSIONS = /\.(ts|tsx|mts|cts)$/i;

export function buildCodeGraph(input: CodeGraphInput): CodeGraph {
  const files: CodeSourceFile[] = [];
  const seenPath = new Set<string>();
  const linesByPath = new Map<string, number>();

  for (const file of input.files) {
    const p = file.path?.trim();
    if (!p || seenPath.has(p)) continue;
    seenPath.add(p);
    files.push({ ...file, path: p });
    linesByPath.set(p, Math.max(0, Math.floor(file.lines ?? 0)));
  }

  const nodesById = new Map<string, CodeGraphNode>();
  const fileNodeId = new Map<string, string>();
  const edges: CodeGraphEdge[] = [];
  const seenEdges = new Set<string>();

  const put = (node: CodeGraphNode) => {
    if (!nodesById.has(node.id)) nodesById.set(node.id, node);
  };
  const pushEdge = (source: string, target: string, kind: CodeEdgeKind) => {
    if (source === target) return;
    const key = `${source}\u0000${target}\u0000${kind}`;
    if (!seenEdges.has(key)) {
      seenEdges.add(key);
      edges.push({ source, target, kind });
    }
  };

  const ensureFileNode = (p: string): string => {
    const existing = fileNodeId.get(p);
    if (existing) return existing;
    const isCode = CODE_EXTENSIONS.test(p);
    const node: CodeGraphNode = {
      id: isCode ? noteNodeId(p) : attachmentNodeId(p),
      kind: isCode ? 'note' : 'attachment',
      path: p,
      lines: linesByPath.get(p) ?? 0,
      linkDegree: 0,
    };
    put(node);
    fileNodeId.set(p, node.id);
    return node.id;
  };

  for (const file of files) ensureFileNode(file.path);

  for (const file of files) {
    const source = fileNodeId.get(file.path)!;
    for (const spec of file.imports ?? []) {
      if (spec.outcome === 'external') continue;
      if (spec.outcome === 'unresolved') {
        const id = ghostNodeId(spec.specifier);
        put({ id, kind: 'ghost', specifier: spec.specifier, linkDegree: 0 });
        pushEdge(source, id, spec.form === 'dynamic' ? 'embed' : 'link');
      } else if (spec.target) {
        const targetId = ensureFileNode(spec.target);
        pushEdge(
          source,
          targetId,
          spec.outcome === 'attachment' ? 'attachment' : spec.form === 'dynamic' ? 'embed' : 'link',
        );
      }
    }
  }

  for (const edge of edges) {
    const src = nodesById.get(edge.source);
    const tgt = nodesById.get(edge.target);
    if (src) src.linkDegree += 1;
    if (tgt) tgt.linkDegree += 1;
  }

  const all = [...nodesById.values()];
  const notes = all
    .filter((n): n is CodeFileNode => n.kind === 'note')
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const rest = all
    .filter((n) => n.kind !== 'note')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { nodes: [...notes, ...rest], edges };
}

export function codeDependencyEdges(graph: CodeGraph): CodeGraphEdge[] {
  const ids = new Set(graph.nodes.filter((n): n is CodeFileNode => n.kind === 'note').map((n) => n.id));
  return graph.edges.filter((e) => (e.kind === 'link' || e.kind === 'embed') && ids.has(e.source) && ids.has(e.target));
}

function stronglyConnectedComponents(
  vertices: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): string[][] {
  let counter = 0;
  const indices = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  const visit = (vertex: string): void => {
    indices.set(vertex, counter);
    lowLink.set(vertex, counter);
    counter += 1;
    stack.push(vertex);
    onStack.add(vertex);
    for (const next of adjacency.get(vertex) ?? []) {
      if (!indices.has(next)) {
        visit(next);
        lowLink.set(vertex, Math.min(lowLink.get(vertex)!, lowLink.get(next)!));
      } else if (onStack.has(next)) {
        lowLink.set(vertex, Math.min(lowLink.get(vertex)!, indices.get(next)!));
      }
    }
    if (lowLink.get(vertex) === indices.get(vertex)) {
      const component: string[] = [];
      for (;;) {
        const popped = stack.pop()!;
        onStack.delete(popped);
        component.push(popped);
        if (popped === vertex) break;
      }
      components.push(component);
    }
  };

  for (const vertex of vertices) if (!indices.has(vertex)) visit(vertex);
  return components;
}

export function inspectCodeGraph(graph: CodeGraph, options: CodeHealthOptions): CodeGraphHealth {
  const notes = graph.nodes.filter((n): n is CodeFileNode => n.kind === 'note');
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const notePathSet = new Set(notes.map((n) => n.path));
  const dependencyEdges = codeDependencyEdges(graph);

  const adjacency = new Map<string, string[]>();
  const seenReverse = new Set<string>();
  const reverseDependencies: Array<{ from: string; to: string }> = [];

  for (const edge of dependencyEdges) {
    const from = noteById.get(edge.source)!.path;
    const to = noteById.get(edge.target)!.path;
    (adjacency.get(from) ?? adjacency.set(from, []).get(from)!).push(to);
    if (from.startsWith('packages/') && to.startsWith('apps/')) {
      const key = `${from}\u0000${to}`;
      if (!seenReverse.has(key)) {
        seenReverse.add(key);
        reverseDependencies.push({ from, to });
      }
    }
  }
  const sortedPaths = notes.map((n) => n.path).sort();
  for (const list of adjacency.values()) list.sort();

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

  const cycles = stronglyConnectedComponents(sortedPaths, adjacency)
    .filter((c) => c.length > 1)
    .map((c) => [...c].sort())
    .sort((a, b) => cmpStr(a.join('\u0000'), b.join('\u0000')));

  const importersByGhost = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    const target = nodeById.get(edge.target);
    const importer = noteById.get(edge.source);
    if (target?.kind === 'ghost' && importer) {
      (importersByGhost.get(target.specifier) ?? importersByGhost.set(target.specifier, new Set()).get(target.specifier)!).add(importer.path);
    }
  }
  const unresolved = [...importersByGhost.entries()]
    .map(([specifier, importers]) => ({ specifier, importers: [...importers].sort() }))
    .sort((a, b) => cmpStr(a.specifier, b.specifier));

  const entries = [...new Set(options.entries)].filter((e) => notePathSet.has(e)).sort();
  const reachable = new Set<string>(entries);
  for (const queue = [...entries]; queue.length > 0; ) {
    const cur = queue.pop()!;
    for (const next of adjacency.get(cur) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  reverseDependencies.sort((a, b) => cmpStr(a.from, b.from) || cmpStr(a.to, b.to));
  const hubLimit = Math.max(0, options.hubLimit ?? 10);
  const largeFileLines = Math.max(1, options.largeFileLines ?? LARGE_FILE_LINES);

  return {
    entries,
    cycles,
    unresolved,
    unreachable: sortedPaths.filter((p) => !reachable.has(p)),
    reverseDependencies,
    hubs: notes
      .filter((n) => n.linkDegree > 0)
      .sort((a, b) => b.linkDegree - a.linkDegree || cmpStr(a.path, b.path))
      .slice(0, hubLimit)
      .map((n) => ({ path: n.path, linkDegree: n.linkDegree })),
    largeFiles: notes
      .filter((n) => n.lines >= largeFileLines)
      .sort((a, b) => b.lines - a.lines || cmpStr(a.path, b.path))
      .map((n) => ({ path: n.path, lines: n.lines })),
    nominated: [...(options.nominations ?? [])]
      .filter(([p]) => !reachable.has(p))
      .map(([p, by]) => ({ path: p, nominatedBy: [...by].sort() }))
      .sort((a, b) => cmpStr(a.path, b.path)),
  };
}
