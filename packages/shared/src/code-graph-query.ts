/**
 * 代码图谱有向查询与改动影响面（纯函数，无 IO）。
 */
import {
  codeAppOf,
  codeDependencyEdges,
  type CodeAttachmentNode,
  type CodeEdgeKind,
  type CodeFileNode,
  type CodeGraph,
  type CodeGraphNode,
} from './code-graph.js';

export type CodeDirection = 'out' | 'in';

export type CodeFileMatch =
  | { found: true; path: string; node: CodeGraphNode }
  | { found: false; reason: 'not-found' | 'ambiguous'; candidates: string[] };

type FileNode = CodeFileNode | CodeAttachmentNode;

const fileNodes = (graph: CodeGraph): FileNode[] =>
  graph.nodes.filter((n): n is FileNode => n.kind === 'note' || n.kind === 'attachment');

export function matchCodeFile(graph: CodeGraph, query: string): CodeFileMatch {
  const raw = query.trim();
  if (!raw) return { found: false, reason: 'not-found', candidates: [] };
  const files = fileNodes(graph);

  if (raw.startsWith('note:') || raw.startsWith('attachment:')) {
    const byId = files.find((n) => n.id === raw);
    return byId ? { found: true, path: byId.path, node: byId } : { found: false, reason: 'not-found', candidates: [] };
  }

  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const exact = files.find((n) => n.path === normalized);
  if (exact) return { found: true, path: exact.path, node: exact };

  const suffix = files.filter((n) => n.path.endsWith(`/${normalized}`));
  if (suffix.length === 1) return { found: true, path: suffix[0]!.path, node: suffix[0]! };
  if (suffix.length > 1) return { found: false, reason: 'ambiguous', candidates: suffix.map((n) => n.path).sort() };
  return { found: false, reason: 'not-found', candidates: [] };
}

export type CodeEdgeRef = { from: string; to: string; kind: CodeEdgeKind };

export type CodeNeighborhood = {
  center: string;
  direction: CodeDirection;
  depth: number;
  paths: string[];
  edges: CodeEdgeRef[];
};

function traverseGraph(
  graph: CodeGraph,
  centerId: string,
  direction: CodeDirection,
  depth: number,
  collectEdges: boolean,
) {
  const pathById = new Map(fileNodes(graph).map((n) => [n.id, n.path]));
  const center = pathById.get(centerId);
  if (!center) return { center: '', pathById, directIds: new Set<string>(), visited: new Set<string>(), edges: [] as CodeEdgeRef[] };

  const adjacency = new Map<string, Array<{ id: string; kind: CodeEdgeKind }>>();
  for (const edge of codeDependencyEdges(graph)) {
    const from = direction === 'out' ? edge.source : edge.target;
    const to = direction === 'out' ? edge.target : edge.source;
    (adjacency.get(from) ?? adjacency.set(from, []).get(from)!).push({ id: to, kind: edge.kind });
  }
  for (const list of adjacency.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1));

  const visited = new Set<string>([centerId]);
  const directIds = new Set<string>();
  const edges: CodeEdgeRef[] = [];
  const seenEdges = new Set<string>();
  let frontier = [centerId];

  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbour of adjacency.get(id) ?? []) {
        if (collectEdges) {
          const from = direction === 'out' ? id : neighbour.id;
          const to = direction === 'out' ? neighbour.id : id;
          const key = `${from}\u0000${to}\u0000${neighbour.kind}`;
          if (!seenEdges.has(key)) {
            seenEdges.add(key);
            edges.push({ from: pathById.get(from)!, to: pathById.get(to)!, kind: neighbour.kind });
          }
        }
        if (visited.has(neighbour.id)) continue;
        visited.add(neighbour.id);
        if (level === 0) directIds.add(neighbour.id);
        next.push(neighbour.id);
      }
    }
    frontier = next;
  }

  return { center, pathById, directIds, visited, edges };
}

export function codeNeighbors(
  graph: CodeGraph,
  centerId: string,
  options: { direction?: CodeDirection; depth?: number } = {},
): CodeNeighborhood {
  const direction = options.direction ?? 'out';
  const depth = Math.max(1, Math.min(10, Math.floor(options.depth ?? 1)));
  const res = traverseGraph(graph, centerId, direction, depth, true);
  if (!res.center) return { center: centerId, direction, depth, paths: [], edges: [] };

  const paths = [...res.visited].filter((id) => id !== centerId).map((id) => res.pathById.get(id)!).sort();
  return { center: res.center, direction, depth, paths, edges: res.edges };
}

export type CodeImpact = {
  center: string;
  depth: number;
  direct: string[];
  transitive: string[];
  byApp: Array<{ app: string; count: number }>;
};

export function codeImpact(graph: CodeGraph, centerId: string, maxDepth = 5): CodeImpact {
  const depth = Math.max(1, Math.min(10, Math.floor(maxDepth)));
  const res = traverseGraph(graph, centerId, 'in', depth, false);
  if (!res.center) return { center: '', depth, direct: [], transitive: [], byApp: [] };

  const direct = [...res.directIds].map((id) => res.pathById.get(id)!).sort();
  const transitive = [...res.visited]
    .filter((id) => id !== centerId && !res.directIds.has(id))
    .map((id) => res.pathById.get(id)!)
    .sort();

  const appCounts = new Map<string, number>();
  for (const filePath of [...direct, ...transitive]) {
    const app = codeAppOf(filePath);
    appCounts.set(app, (appCounts.get(app) ?? 0) + 1);
  }

  return {
    center: res.center,
    depth,
    direct,
    transitive,
    byApp: [...appCounts.entries()].map(([app, count]) => ({ app, count })).sort((a, b) => b.count - a.count || (a.app < b.app ? -1 : 1)),
  };
}
