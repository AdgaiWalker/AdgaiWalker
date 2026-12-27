/**
 * 知识图谱局部邻域与结构体检 —— 纯函数，仅依赖 `./graph-types.js`。
 */
import type {
  GraphEdge,
  GraphNode,
  GraphNoteNode,
  KnowledgeGraph,
} from './graph-types.js';

type CachedGraphIndex = {
  nodesRef: KnowledgeGraph['nodes'];
  edgesRef: KnowledgeGraph['edges'];
  nodeCount: number;
  edgeCount: number;
  nodeById: Map<string, GraphNode>;
  nodeOrder: Map<string, number>;
  adjacency: Map<string, string[]>;
  incidentEdges: Map<string, Array<{ edge: GraphEdge; index: number }>>;
};

const graphIndexCache = new WeakMap<KnowledgeGraph, CachedGraphIndex>();

function getGraphIndex(graph: KnowledgeGraph): CachedGraphIndex {
  const existing = graphIndexCache.get(graph);
  if (
    existing &&
    existing.nodesRef === graph.nodes &&
    existing.edgesRef === graph.edges &&
    existing.nodeCount === graph.nodes.length &&
    existing.edgeCount === graph.edges.length
  ) {
    return existing;
  }

  const nodeById = new Map<string, GraphNode>();
  const nodeOrder = new Map<string, number>();
  for (let i = 0; i < graph.nodes.length; i += 1) {
    const node = graph.nodes[i]!;
    nodeById.set(node.id, node);
    nodeOrder.set(node.id, i);
  }

  const adjacency = new Map<string, string[]>();
  const incidentEdges = new Map<string, Array<{ edge: GraphEdge; index: number }>>();
  for (let i = 0; i < graph.edges.length; i += 1) {
    const edge = graph.edges[i]!;
    let srcAdj = adjacency.get(edge.source);
    if (!srcAdj) {
      srcAdj = [];
      adjacency.set(edge.source, srcAdj);
    }
    srcAdj.push(edge.target);

    let tgtAdj = adjacency.get(edge.target);
    if (!tgtAdj) {
      tgtAdj = [];
      adjacency.set(edge.target, tgtAdj);
    }
    tgtAdj.push(edge.source);

    let srcInc = incidentEdges.get(edge.source);
    if (!srcInc) {
      srcInc = [];
      incidentEdges.set(edge.source, srcInc);
    }
    srcInc.push({ edge, index: i });
  }

  const index: CachedGraphIndex = {
    nodesRef: graph.nodes,
    edgesRef: graph.edges,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    nodeById,
    nodeOrder,
    adjacency,
    incidentEdges,
  };
  graphIndexCache.set(graph, index);
  return index;
}

export function findGraphNode(
  graph: KnowledgeGraph,
  id: string,
): GraphNode | undefined {
  const index = getGraphIndex(graph);
  const node = index.nodeById.get(id);
  if (!node) return undefined;
  const order = index.nodeOrder.get(id);
  if (order === undefined || graph.nodes[order] !== node || node.id !== id) {
    graphIndexCache.delete(graph);
    return getGraphIndex(graph).nodeById.get(id);
  }
  return node;
}

export type GraphNeighborhood = {
  centerId: string;
  depth: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
};

/**
 * 局部图（Obsidian Local Graph）：以 nodeId 为中心、按无向邻接展开 depth 层。
 * 无向是刻意的：Obsidian 的局部图同时呈现出链与反向链接。
 */
export function graphNeighbors(
  graph: KnowledgeGraph,
  nodeId: string,
  depth = 1,
): GraphNeighborhood {
  const wantedDepth = Math.max(1, Math.min(5, Math.floor(depth)));
  const index = getGraphIndex(graph);
  const center = index.nodeById.get(nodeId);
  if (!center) return { centerId: nodeId, depth: wantedDepth, nodes: [], edges: [] };

  const visited = new Set<string>([nodeId]);
  let frontier = [nodeId];
  for (let level = 0; level < wantedDepth; level += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbour of index.adjacency.get(id) ?? []) {
        if (visited.has(neighbour)) continue;
        visited.add(neighbour);
        next.push(neighbour);
      }
    }
    if (next.length === 0) break;
    frontier = next;
  }

  const orderedNodes: Array<{ node: GraphNode; order: number }> = [];
  const orderedEdges: Array<{ edge: GraphEdge; order: number }> = [];
  for (const id of visited) {
    const node = index.nodeById.get(id);
    if (node) orderedNodes.push({ node, order: index.nodeOrder.get(id) ?? 0 });
    for (const entry of index.incidentEdges.get(id) ?? []) {
      if (visited.has(entry.edge.target)) {
        orderedEdges.push({ edge: entry.edge, order: entry.index });
      }
    }
  }
  orderedNodes.sort((a, b) => a.order - b.order);
  orderedEdges.sort((a, b) => a.order - b.order);

  return {
    centerId: nodeId,
    depth: wantedDepth,
    nodes: orderedNodes.map((entry) => entry.node),
    edges: orderedEdges.map((entry) => entry.edge),
  };
}

export type GraphIssueKind =
  | 'orphan'
  | 'broken-link'
  | 'one-way-link'
  | 'series-without-links'
  | 'attachment-orphan';

export type GraphIssue = {
  kind: GraphIssueKind;
  /** 可点击跳转的节点 id；主题线类问题为空字符串 */
  nodeId: string;
  slug: string;
  title: string;
  detail: string;
  /** 主题线类问题的成员 slug 列表 */
  members?: string[];
};

/**
 * 结构体检（PRD §6.2）——「图给人看形状，清单给人动手」。
 * `orphan` 用 linkDegree（无正文内链）而非 totalDegree，与 Obsidian 的 Orphans 语义刻意区分。
 */
export function computeGraphIssues(
  graph: KnowledgeGraph,
): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const notes = graph.nodes.filter(
    (node): node is GraphNoteNode => node.kind === 'note',
  );
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));

  // 孤岛：正文里没有任何文章互相引用
  for (const note of notes) {
    if (note.linkDegree === 0) {
      issues.push({
        kind: 'orphan',
        nodeId: note.id,
        slug: note.slug,
        title: note.title,
        detail: '正文里没有任何文章互相引用（正文内链 0）',
      });
    }
  }

  // 坏链：被引用但尚不存在的笔记
  const incoming = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'link') continue;
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    const source = byId.get(edge.source);
    incoming.get(edge.target)!.push(source?.kind === 'note' ? source.slug : edge.source);
  }
  for (const node of graph.nodes) {
    if (node.kind !== 'ghost') continue;
    const sources = [...new Set(incoming.get(node.id) ?? [])].sort();
    issues.push({
      kind: 'broken-link',
      nodeId: node.id,
      slug: node.slug,
      title: node.slug,
      detail: sources.length
        ? `被 ${sources.join('、')} 引用，但没有对应文章`
        : '被引用但没有对应文章',
      members: sources,
    });
  }

  // 单向链接：A → B 有边，B → A 无边（按无序对去重，只报一次）
  const linkPairs = new Set(
    graph.edges.filter((edge) => edge.kind === 'link').map((edge) => `${edge.source}\u0000${edge.target}`),
  );
  const reported = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'link') continue;
    const back = `${edge.target}\u0000${edge.source}`;
    if (linkPairs.has(back)) continue;
    const pairKey = [edge.source, edge.target].sort().join('\u0000');
    if (reported.has(pairKey)) continue;
    reported.add(pairKey);
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) continue;
    issues.push({
      kind: 'one-way-link',
      nodeId: edge.source,
      slug: source.kind === 'note' ? source.slug : '',
      title: source.kind === 'note' ? source.title : edge.source,
      detail: `${source.kind === 'note' ? source.slug : edge.source} → ${
        target.kind === 'note' ? target.slug : edge.target
      } 是单向链接，反向没有回引`,
    });
  }

  // 只有主题线、成员之间没有互引
  const seriesGroups = new Map<string, GraphNoteNode[]>();
  for (const note of notes) {
    const series = note.series.trim();
    if (!series) continue;
    if (!seriesGroups.has(series)) seriesGroups.set(series, []);
    seriesGroups.get(series)!.push(note);
  }
  for (const [series, members] of seriesGroups) {
    if (members.length < 2) continue;
    const ids = new Set(members.map((node) => node.id));
    const hasInternalLink = graph.edges.some(
      (edge) =>
        edge.kind === 'link' && ids.has(edge.source) && ids.has(edge.target),
    );
    if (hasInternalLink) continue;
    issues.push({
      kind: 'series-without-links',
      nodeId: '',
      slug: '',
      title: series,
      detail: `主题线「${series}」的 ${members.length} 篇之间没有任何正文互引`,
      members: members.map((node) => node.slug),
    });
  }

  // 附件孤岛
  for (const node of graph.nodes) {
    if (node.kind !== 'attachment' || node.totalDegree > 0) continue;
    issues.push({
      kind: 'attachment-orphan',
      nodeId: node.id,
      slug: '',
      title: node.path,
      detail: '没有任何正文引用这个附件',
    });
  }

  return issues;
}
