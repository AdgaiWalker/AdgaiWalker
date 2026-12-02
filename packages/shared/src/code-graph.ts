/**
 * 代码架构图谱数据类型、阈值与纯函数构建（无 IO）。
 */
import type { ResolutionOutcome } from './code-resolve.js';
import {
  GRAPH_DEFAULT_SEED,
  attachmentNodeId,
  ghostNodeId,
  noteNodeId,
  tagNodeId,
} from './graph-types.js';

export type CodeNodeKind = 'note' | 'ghost' | 'tag' | 'attachment';
export type CodeEdgeKind = 'link' | 'embed' | 'tag' | 'attachment';

export type CodeImport = {
  specifier: string;
  form: 'static' | 'dynamic';
  outcome: ResolutionOutcome;
  target: string | null;
};

export type CodeSourceFile = {
  path: string;
  created?: string;
  lines?: number;
  imports?: readonly CodeImport[];
};

type CodeNodeBase = {
  id: string;
  kind: CodeNodeKind;
  label: string;
  totalDegree: number;
  linkDegree: number;
  inDegree: number;
  outDegree: number;
};

export type CodeFileNode = CodeNodeBase & {
  kind: 'note';
  path: string;
  app: string;
  extension: string;
  created: string;
  lines: number;
};

export type CodeAttachmentNode = CodeNodeBase & {
  kind: 'attachment';
  path: string;
  app: string;
  extension: string;
  created: string;
  lines: number;
};

export type CodeTagNode = CodeNodeBase & { kind: 'tag'; tag: string };
export type CodeGhostNode = CodeNodeBase & { kind: 'ghost'; specifier: string };
export type CodeGraphNode = CodeFileNode | CodeAttachmentNode | CodeTagNode | CodeGhostNode;
export type CodeGraphEdge = { source: string; target: string; kind: CodeEdgeKind };

export type CodeGraph = {
  generatedAt: string;
  seed: number;
  nodes: CodeGraphNode[];
  edges: CodeGraphEdge[];
};

export type CodeGraphInput = {
  files: readonly CodeSourceFile[];
  now?: string;
  seed?: number;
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

const basenameOf = (filePath: string): string => filePath.slice(filePath.lastIndexOf('/') + 1);

function extensionOf(filePath: string): string {
  const base = basenameOf(filePath);
  const cut = base.lastIndexOf('.');
  return cut <= 0 ? '' : base.slice(cut).toLowerCase();
}

export function codeAppOf(filePath: string): string {
  const parts = filePath.split('/');
  return (parts[0] === 'apps' || parts[0] === 'packages') && parts.length >= 2
    ? `${parts[0]}/${parts[1]}`
    : (parts[0] ?? '');
}

const zeroDegrees = () => ({ totalDegree: 0, linkDegree: 0, inDegree: 0, outDegree: 0 });

export function buildCodeGraph(input: CodeGraphInput): CodeGraph {
  const files: CodeSourceFile[] = [];
  const seenPath = new Set<string>();
  const basenameCount = new Map<string, number>();
  const createdByPath = new Map<string, string>();
  const linesByPath = new Map<string, number>();

  for (const file of input.files) {
    const p = file.path?.trim();
    if (!p || seenPath.has(p)) continue;
    seenPath.add(p);
    files.push({ ...file, path: p });
    const base = basenameOf(p);
    basenameCount.set(base, (basenameCount.get(base) ?? 0) + 1);
    createdByPath.set(p, file.created ?? '');
    linesByPath.set(p, Math.max(0, Math.floor(file.lines ?? 0)));
  }

  const labelFor = (p: string): string => {
    const base = basenameOf(p);
    const isCode = CODE_EXTENSIONS.test(p);
    const raw = (basenameCount.get(base) ?? 0) > 1 ? p : base;
    return isCode ? raw.replace(/\.[^./]*$/, '') : raw;
  };

  const nodesById = new Map<string, CodeGraphNode>();
  const fileNodeId = new Map<string, string>();
  const edges: CodeGraphEdge[] = [];
  const seenEdges = new Set<string>();

  const put = (node: CodeGraphNode) => { if (!nodesById.has(node.id)) nodesById.set(node.id, node); };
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
      ...zeroDegrees(),
      id: isCode ? noteNodeId(p) : attachmentNodeId(p),
      kind: isCode ? 'note' : 'attachment',
      path: p,
      label: labelFor(p),
      app: codeAppOf(p),
      extension: extensionOf(p),
      created: createdByPath.get(p) ?? '',
      lines: linesByPath.get(p) ?? 0,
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
        put({ id, kind: 'ghost', label: spec.specifier, specifier: spec.specifier, ...zeroDegrees() });
        pushEdge(source, id, spec.form === 'dynamic' ? 'embed' : 'link');
      } else if (spec.target) {
        const targetId = ensureFileNode(spec.target);
        pushEdge(source, targetId, spec.outcome === 'attachment' ? 'attachment' : spec.form === 'dynamic' ? 'embed' : 'link');
      }
    }
    const ext = extensionOf(file.path);
    if (ext) {
      const id = tagNodeId(ext);
      put({ id, kind: 'tag', label: ext, tag: ext, ...zeroDegrees() });
      pushEdge(source, id, 'tag');
    }
  }

  for (const edge of edges) {
    const src = nodesById.get(edge.source);
    const tgt = nodesById.get(edge.target);
    if (src) { src.outDegree += 1; src.totalDegree += 1; }
    if (tgt) { tgt.inDegree += 1; tgt.totalDegree += 1; }
    if (edge.kind !== 'tag') {
      if (src) src.linkDegree += 1;
      if (tgt) tgt.linkDegree += 1;
    }
  }

  const all = [...nodesById.values()];
  const notes = all.filter((n): n is CodeFileNode => n.kind === 'note').sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const rest = all.filter((n) => n.kind !== 'note').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return { generatedAt: input.now ?? new Date().toISOString(), seed: input.seed ?? GRAPH_DEFAULT_SEED, nodes: [...notes, ...rest], edges };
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

  const cycles = stronglyConnectedComponents(sortedPaths, adjacency)
    .filter((c) => c.length > 1)
    .map((c) => [...c].sort())
    .sort((a, b) => (a.join('\u0000') < b.join('\u0000') ? -1 : 1));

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
    .sort((a, b) => (a.specifier < b.specifier ? -1 : 1));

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

  reverseDependencies.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1));
  const hubLimit = Math.max(0, options.hubLimit ?? 10);
  const largeFileLines = Math.max(1, options.largeFileLines ?? LARGE_FILE_LINES);

  return {
    entries,
    cycles,
    unresolved,
    unreachable: sortedPaths.filter((p) => !reachable.has(p)),
    reverseDependencies,
    hubs: notes.filter((n) => n.linkDegree > 0).sort((a, b) => b.linkDegree - a.linkDegree || (a.path < b.path ? -1 : 1)).slice(0, hubLimit).map((n) => ({ path: n.path, linkDegree: n.linkDegree })),
    largeFiles: notes.filter((n) => n.lines >= largeFileLines).sort((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1)).map((n) => ({ path: n.path, lines: n.lines })),
    nominated: [...(options.nominations ?? [])].filter(([p]) => !reachable.has(p)).map(([p, by]) => ({ path: p, nominatedBy: [...by].sort() })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}
