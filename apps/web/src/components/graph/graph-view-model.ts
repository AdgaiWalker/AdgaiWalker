/**
 * 图谱视图模型 —— 纯函数，无 DOM、无 IO。
 *
 * 把「图数据 + 四组设置」推导成「该画什么」：可见节点/可见边/分组配色/查询文档。
 * 设置类型、默认值、配色板与检索帮助定义于 `./graph-settings.ts`。
 */
import {
  evaluateGraphQuery,
  parseGraphQuery,
  type GraphNode,
  type GraphNodeKind,
  type GraphNoteNode,
  type GraphQueryDoc,
} from '@walker/shared';
import type { GraphLocalSettings, GraphQueryHelp, GraphSettings } from './graph-settings';

export {
  GRAPH_DEFAULT_SETTINGS,
  GRAPH_GROUP_PALETTE,
  GRAPH_QUERY_HELP,
  createDefaultGraphSettings,
  nextGroupColor,
  type GraphDisplay,
  type GraphFilters,
  type GraphForceSettings,
  type GraphGroup,
  type GraphLocalSettings,
  type GraphQueryHelp,
  type GraphSettings,
} from './graph-settings';

export function graphQueryDoc(
  node: GraphNode,
  body = '',
): GraphQueryDoc {
  const base = {
    id: node.id,
    kind: node.kind,
    body,
    inDegree: node.inDegree,
    outDegree: node.outDegree,
    totalDegree: node.totalDegree,
    linkDegree: node.linkDegree,
  };
  if (node.kind === 'note') {
    return {
      ...base,
      slug: node.slug,
      title: node.title,
      path: `content/log/${node.slug}.md`,
      tags: node.tags,
      tag: '',
      props: {
        hall: node.hall || null,
        type: node.type || null,
        form: node.form || null,
        domain: node.domain || null,
        series: node.series || null,
        seriesOrder: node.seriesOrder,
        date: node.date || null,
        updated: node.updated || null,
        created: node.created || null,
        tags: node.tags.join(' '),
      },
    };
  }
  if (node.kind === 'ghost') {
    return {
      ...base,
      slug: node.slug,
      title: node.slug,
      path: `content/log/${node.slug}.md`,
      tags: [],
      tag: '',
      props: { exists: null },
    };
  }
  if (node.kind === 'tag') {
    return {
      ...base,
      slug: '',
      title: `#${node.tag}`,
      path: '',
      tags: [node.tag],
      tag: node.tag,
      props: { tag: node.tag },
    };
  }
  return {
    ...base,
    slug: '',
    title: node.path,
    path: node.path,
    tags: [],
    tag: '',
    props: { attachment: node.path },
  };
}

// ---------------------------------------------------------------- 领域接缝

/** 视图层与引擎只要求节点具备这些字段（内容图谱与代码图谱都满足） */
export type GraphViewNode = {
  id: string;
  kind: GraphNodeKind;
  inDegree: number;
  outDegree: number;
  totalDegree: number;
  linkDegree: number;
};

export type GraphViewEdge = { source: string; target: string };

export type GraphViewData<Node extends GraphViewNode> = {
  nodes: readonly Node[];
  edges: readonly GraphViewEdge[];
  /** 布局随机种子：同数据必须同布局 */
  seed: number;
};

/** 节点在界面上的呈现方式：叫它什么、点了去哪、复制什么 */
export type GraphNodeView<Node extends GraphViewNode> = {
  label(node: Node): string;
  /** 可跳转地址；null = 菜单里不出现「在新标签打开」 */
  href(node: Node): string | null;
  /** 复制链接的文本；缺省用 `href ?? label` */
  copyText?(node: Node): string;
};

export type GraphActivateOps = {
  /** 把查询串写进筛选框（点标签 / 「以它为起点筛选」用） */
  setSearch(query: string): void;
};

/**
 * 一个图谱领域要回答的全部差异。
 * 视图层只认这个接口，不认识「内容」或「代码」—— 这是引擎能零改动复用的原因。
 */
export type GraphDomain<Node extends GraphViewNode> = GraphNodeView<Node> & {
  /** 节点 → 检索文档（正文从哪来由领域自己决定） */
  queryDoc(node: Node): GraphQueryDoc;
  /** Animate 的出现顺序（按时间升序） */
  order(nodes: readonly Node[]): Node[];
  /** 点击节点 */
  activate(node: Node, ops: GraphActivateOps): void;
  /** 右键「以它为起点筛选」 */
  filterFrom(node: Node, ops: GraphActivateOps): void;
  queryHelp: GraphQueryHelp;
};

export type GraphViewState<Node extends GraphViewNode = GraphNode> = {
  nodes: Node[];
  edges: GraphViewEdge[];
  /** 命中颜色组的节点 → 颜色；未命中者不在表内（由引擎取类型语义色） */
  colors: Map<string, string>;
  /** 查询语法错误（画布不崩，只在面板上如实提示） */
  queryError: string | null;
};

/**
 * 由设置推导可见图。
 * Orphans 的判定落在**可见边集**上：与 Obsidian 一致——关掉标签后只靠标签连接的
 * 笔记就真的成了孤岛，应当被 Orphans 过滤掉。
 */
export function applyGraphSettings<Node extends GraphViewNode>(
  graph: GraphViewData<Node>,
  settings: GraphSettings,
  domain: GraphDomain<Node>,
): GraphViewState<Node> {
  const { filters } = settings;

  let parsed: ReturnType<typeof parseGraphQuery> | null = null;
  if (filters.search.trim()) parsed = parseGraphQuery(filters.search);

  const docs = new Map<string, GraphQueryDoc>();
  for (const node of graph.nodes) docs.set(node.id, domain.queryDoc(node));

  let visible = graph.nodes.filter((node) => {
    if (node.kind === 'tag') return filters.tags;
    if (node.kind === 'attachment') return filters.attachments;
    if (node.kind === 'ghost') return !filters.existingFilesOnly;
    return true;
  });

  if (parsed?.ok) {
    const query = parsed.query;
    visible = visible.filter((node) => {
      const doc = docs.get(node.id);
      return doc ? evaluateGraphQuery(query, doc) : false;
    });
  }

  const visibleIds = new Set(visible.map((node) => node.id));
  let edges = graph.edges.filter(
    (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target),
  );

  if (!filters.orphans) {
    const connected = new Set<string>();
    for (const edge of edges) {
      connected.add(edge.source);
      connected.add(edge.target);
    }
    visible = visible.filter((node) => node.kind !== 'note' || connected.has(node.id));
    const stillVisible = new Set(visible.map((node) => node.id));
    edges = edges.filter(
      (edge) => stillVisible.has(edge.source) && stillVisible.has(edge.target),
    );
  }

  // 颜色组：列表从上到下优先匹配；未命中者不预设颜色（由引擎取类型语义色）
  const colors = new Map<string, string>();
  const groupQueries = settings.groups.map((group) => ({
    group,
    parsed: group.query.trim() ? parseGraphQuery(group.query) : null,
  }));
  for (const node of visible) {
    const doc = docs.get(node.id)!;
    for (const { group, parsed: groupQuery } of groupQueries) {
      if (!groupQuery?.ok) continue;
      if (evaluateGraphQuery(groupQuery.query, doc)) {
        colors.set(node.id, group.color);
        break;
      }
    }
  }

  return {
    nodes: visible,
    edges,
    colors,
    queryError: parsed && !parsed.ok ? parsed.error : null,
  };
}

function edgeKey(edge: GraphViewEdge): string {
  return edge.source < edge.target
    ? `${edge.source}\u0000${edge.target}`
    : `${edge.target}\u0000${edge.source}`;
}

function appendAdjacencyEdge(
  map: Map<string, GraphViewEdge[]>,
  key: string,
  edge: GraphViewEdge,
): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(edge);
  else map.set(key, [edge]);
}

/**
 * 局部关系图邻域（应用：`localJumps` + 正向/反向链接 + 其他节点间的链接）。
 *
 * 先单遍构建出入边邻接表再按层 BFS，复杂度 O(|V| + |E|)；
 * `interlinks` 关闭时只保留逐层遍历用到的边。
 */
export function localNeighborhood<Node extends GraphViewNode>(
  graph: GraphViewData<Node>,
  centerId: string,
  local: GraphLocalSettings,
): { nodes: Node[]; edges: GraphViewEdge[] } {
  const depth = Math.max(1, Math.min(5, Math.floor(local.depth)));
  const hasCenter = graph.nodes.some((node) => node.id === centerId);
  if (!hasCenter) return { nodes: [], edges: [] };

  const outEdges = new Map<string, GraphViewEdge[]>();
  const inEdges = new Map<string, GraphViewEdge[]>();
  for (const edge of graph.edges) {
    if (local.forelinks) appendAdjacencyEdge(outEdges, edge.source, edge);
    if (local.backlinks) appendAdjacencyEdge(inEdges, edge.target, edge);
  }

  const visited = new Set<string>([centerId]);
  const traversed = new Set<string>();

  const visitEdge = (edge: GraphViewEdge, neighbour: string, next: string[]) => {
    traversed.add(edgeKey(edge));
    if (visited.has(neighbour)) return;
    visited.add(neighbour);
    next.push(neighbour);
  };

  let frontier = [centerId];
  for (let level = 0; level < depth; level += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      if (local.forelinks) {
        for (const edge of outEdges.get(id) ?? []) visitEdge(edge, edge.target, next);
      }
      if (local.backlinks) {
        for (const edge of inEdges.get(id) ?? []) visitEdge(edge, edge.source, next);
      }
    }
    if (next.length === 0) break;
    frontier = next;
  }

  return {
    nodes: graph.nodes.filter((node) => visited.has(node.id)),
    edges: graph.edges.filter((edge) => {
      if (!visited.has(edge.source) || !visited.has(edge.target)) return false;
      if (local.interlinks) return true;
      return traversed.has(edgeKey(edge));
    }),
  };
}

export function nodeLabel(node: GraphNode): string {
  if (node.kind === 'note') return node.title;
  if (node.kind === 'tag') return `#${node.tag}`;
  if (node.kind === 'ghost') return node.slug;
  return node.path.split('/').pop() ?? node.path;
}

/** Animate：按 created 升序给出笔记的出现顺序 */
export function animateOrder(nodes: readonly GraphNode[]): GraphNoteNode[] {
  return nodes
    .filter((node): node is GraphNoteNode => node.kind === 'note')
    .slice()
    .sort((a, b) => {
      const left = a.created || a.date;
      const right = b.created || b.date;
      if (left === right) return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
      return left < right ? -1 : 1;
    });
}
