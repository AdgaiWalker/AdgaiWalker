/**
 * 图谱视图模型与设置契约（纯函数，无 DOM、无 IO）。
 */
import {
  evaluateGraphQuery,
  parseGraphQuery,
  type GraphEdge,
  type GraphNode,
  type GraphQueryDoc,
  type GraphQueryNode,
  type KnowledgeGraph,
} from '@walker/shared/graph';

export type GraphFilters = {
  search: string;
  tags: boolean;
  attachments: boolean;
  existingFilesOnly: boolean;
  orphans: boolean;
};

export type GraphLocalSettings = {
  depth: number;
  forelinks: boolean;
  backlinks: boolean;
  interlinks: boolean;
};

export type GraphSettings = {
  filters: GraphFilters;
  local: GraphLocalSettings;
};

export const GRAPH_DEFAULT_SETTINGS: GraphSettings = {
  filters: {
    search: '',
    tags: false,
    attachments: false,
    existingFilesOnly: false,
    orphans: true,
  },
  local: {
    depth: 1,
    forelinks: true,
    backlinks: true,
    interlinks: false,
  },
};

export function createDefaultGraphSettings(): GraphSettings {
  return {
    filters: { ...GRAPH_DEFAULT_SETTINGS.filters },
    local: { ...GRAPH_DEFAULT_SETTINGS.local },
  };
}

export const GRAPH_QUERY_HELP = [
  { syntax: 'a b', description: '同时包含' },
  { syntax: '"a b"', description: '精确短语' },
  { syntax: 'a OR b', description: '任一命中' },
  { syntax: '-a', description: '排除' },
  { syntax: '(a OR b) c', description: '括号控制优先级' },
  { syntax: 'file:ferry', description: '标题或 slug' },
  { syntax: 'path:content/log', description: '内容路径' },
  { syntax: 'content:差距', description: '正文' },
  { syntax: 'tag:#AI', description: '标签' },
  { syntax: 'line:(a b)', description: '同一行内' },
  { syntax: 'block:(a b)', description: '同一段落内' },
  { syntax: 'section:(a b)', description: '同一标题区间内' },
  { syntax: 'task: / task-todo: / task-done:', description: '任务行' },
  { syntax: '[series:Ferry]', description: 'frontmatter 属性取值' },
  { syntax: '[seriesOrder:<3]', description: '属性数值比较（< 与 >）' },
  { syntax: '[updated:null]', description: '属性存在但为空' },
  { syntax: '/正则/', description: 'JavaScript 风格正则' },
  { syntax: 'match-case:x', description: '区分大小写（默认忽略）' },
] as const;

export function nodeLabel(node: GraphNode): string {
  if (node.kind === 'note') return node.title;
  if (node.kind === 'tag') return `#${node.tag}`;
  if (node.kind === 'ghost') return node.slug;
  return node.path.split('/').pop() ?? node.path;
}

export function nodeHref(node: GraphNode, browsePath: string): string | null {
  return node.kind === 'note' || node.kind === 'ghost'
    ? `${browsePath}/${encodeURIComponent(node.slug)}`
    : null;
}

export function nodeQuery(node: GraphNode): string {
  if (node.kind === 'tag') return `tag:#${node.tag}`;
  if (node.kind === 'attachment') return node.path.split('/').pop() ?? node.path;
  return node.slug;
}

export function graphQueryDoc(node: GraphNode, body = ''): GraphQueryDoc {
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
    return { ...base, slug: node.slug, title: node.slug, path: `content/log/${node.slug}.md`, tags: [], tag: '', props: { exists: null } };
  }
  if (node.kind === 'tag') {
    return { ...base, slug: '', title: `#${node.tag}`, path: '', tags: [node.tag], tag: node.tag, props: { tag: node.tag } };
  }
  return { ...base, slug: '', title: node.path, path: node.path, tags: [], tag: '', props: { attachment: node.path } };
}

function astNeedsBodies(node: GraphQueryNode): boolean {
  switch (node.kind) {
    case 'and':
    case 'or':
      return node.children.some(astNeedsBodies);
    case 'not':
      return astNeedsBodies(node.child);
    case 'scope':
      return true;
    case 'match':
      return node.field === 'content' || node.field === 'any';
    case 'property':
      return false;
  }
}

export function graphQueryNeedsBodies(search: string): boolean {
  const trimmed = search.trim();
  if (!trimmed) return false;
  const parsed = parseGraphQuery(trimmed);
  return parsed.ok ? astNeedsBodies(parsed.query) : false;
}

export function applyGraphSettings(
  graph: Pick<KnowledgeGraph, 'nodes' | 'edges'>,
  settings: GraphSettings,
  bodies: Readonly<Record<string, string>> = {},
): { nodes: GraphNode[]; edges: GraphEdge[]; queryError: string | null } {
  const { filters } = settings;
  const parsed = filters.search.trim() ? parseGraphQuery(filters.search) : null;

  let visible = graph.nodes.filter((node) => {
    if (node.kind === 'tag') return filters.tags;
    if (node.kind === 'attachment') return filters.attachments;
    if (node.kind === 'ghost') return !filters.existingFilesOnly;
    return true;
  });

  if (parsed?.ok) {
    const query = parsed.query;
    visible = visible.filter((node) => {
      const body = node.kind === 'note' ? (bodies[node.slug] ?? '') : '';
      return evaluateGraphQuery(query, graphQueryDoc(node, body));
    });
  }

  const visibleIds = new Set(visible.map((node) => node.id));
  let edges = graph.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target));

  if (!filters.orphans) {
    const connected = new Set<string>();
    for (const edge of edges) {
      connected.add(edge.source);
      connected.add(edge.target);
    }
    visible = visible.filter((node) => node.kind !== 'note' || connected.has(node.id));
    const stillVisible = new Set(visible.map((node) => node.id));
    edges = edges.filter((edge) => stillVisible.has(edge.source) && stillVisible.has(edge.target));
  }

  return { nodes: visible, edges, queryError: parsed && !parsed.ok ? parsed.error : null };
}

function edgeKey(edge: GraphEdge): string {
  return edge.source < edge.target ? `${edge.source}\u0000${edge.target}` : `${edge.target}\u0000${edge.source}`;
}

export function localNeighborhood(
  graph: Pick<KnowledgeGraph, 'nodes' | 'edges'>,
  centerId: string,
  local: GraphLocalSettings,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const depth = Math.max(1, Math.min(5, Math.floor(local.depth)));
  if (!graph.nodes.some((node) => node.id === centerId)) return { nodes: [], edges: [] };

  const outEdges = new Map<string, GraphEdge[]>();
  const inEdges = new Map<string, GraphEdge[]>();
  for (const edge of graph.edges) {
    if (local.forelinks) (outEdges.get(edge.source) ?? outEdges.set(edge.source, []).get(edge.source)!).push(edge);
    if (local.backlinks) (inEdges.get(edge.target) ?? inEdges.set(edge.target, []).get(edge.target)!).push(edge);
  }

  const visited = new Set<string>([centerId]);
  const traversed = new Set<string>();
  const visit = (edge: GraphEdge, neighbour: string, next: string[]) => {
    traversed.add(edgeKey(edge));
    if (!visited.has(neighbour)) {
      visited.add(neighbour);
      next.push(neighbour);
    }
  };

  let frontier = [centerId];
  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      if (local.forelinks) for (const edge of outEdges.get(id) ?? []) visit(edge, edge.target, next);
      if (local.backlinks) for (const edge of inEdges.get(id) ?? []) visit(edge, edge.source, next);
    }
    frontier = next;
  }

  return {
    nodes: graph.nodes.filter((node) => visited.has(node.id)),
    edges: graph.edges.filter((edge) => {
      if (!visited.has(edge.source) || !visited.has(edge.target)) return false;
      return local.interlinks || traversed.has(edgeKey(edge));
    }),
  };
}
