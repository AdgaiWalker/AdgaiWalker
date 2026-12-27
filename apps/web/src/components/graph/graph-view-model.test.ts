import { describe, expect, it } from 'vitest';
import { buildKnowledgeGraph, type GraphNode, type KnowledgeGraph } from '@walker/shared/graph';
import {
  applyGraphSettings,
  createDefaultGraphSettings,
  GRAPH_DEFAULT_SETTINGS,
  graphQueryNeedsBodies,
  localNeighborhood,
  type GraphSettings,
} from './graph-view-model';

const apply = (graph: KnowledgeGraph, settings: GraphSettings, bodies: Record<string, string> = {}) =>
  applyGraphSettings(graph, settings, bodies);

function fixture(): KnowledgeGraph {
  return buildKnowledgeGraph({
    items: [
      { slug: 'hub', title: 'Hub', date: '2026-01-01', tags: ['AI'], body: '[[leaf]] 与 [[missing]]' },
      { slug: 'leaf', title: 'Leaf', date: '2026-02-01', tags: ['AI'], created: '2026-02-01', body: '' },
      { slug: 'lonely', title: 'Lonely', date: '2026-03-01', tags: [], body: '' },
    ],
    attachments: ['content/log/孤图.png'],
    seed: 5,
    now: '2026-09-14T00:00:00.000Z',
  });
}

const withSettings = (patch: { filters?: Partial<GraphSettings['filters']>; local?: Partial<GraphSettings['local']> }): GraphSettings => {
  const base = createDefaultGraphSettings();
  return { filters: { ...base.filters, ...patch.filters }, local: { ...base.local, ...patch.local } };
};

describe('默认设置', () => {
  it('Filters 与 Local 默认值且恢复默认返回全新对象', () => {
    expect(GRAPH_DEFAULT_SETTINGS.filters).toEqual({
      search: '', tags: false, attachments: false, existingFilesOnly: false, orphans: true,
    });
    expect(GRAPH_DEFAULT_SETTINGS.local).toEqual({
      depth: 1, forelinks: true, backlinks: true, interlinks: false,
    });
    const a = createDefaultGraphSettings();
    const b = createDefaultGraphSettings();
    a.filters.tags = true;
    a.local.depth = 3;
    expect(b.filters.tags).toBe(false);
    expect(b.local.depth).toBe(1);
  });
});

describe('过滤器', () => {
  it('标签/附件默认关、仅已创建隐藏幽灵、orphans 过滤孤立笔记', () => {
    const graph = fixture();
    const off = apply(graph, createDefaultGraphSettings());
    expect(off.nodes.filter((n) => n.kind === 'tag')).toHaveLength(0);
    expect(off.nodes.filter((n) => n.kind === 'attachment')).toHaveLength(0);
    expect(off.nodes.some((n) => n.kind === 'ghost')).toBe(true);
    expect(off.nodes.some((n) => n.kind === 'note' && n.slug === 'lonely')).toBe(true);

    const onTags = apply(graph, withSettings({ filters: { tags: true } }));
    expect(onTags.nodes.filter((n) => n.kind === 'tag').length).toBeGreaterThan(0);
    expect(onTags.edges.length).toBeGreaterThan(off.edges.length);

    expect(apply(graph, withSettings({ filters: { attachments: true } })).nodes.filter((n) => n.kind === 'attachment')).toHaveLength(1);
    expect(apply(graph, withSettings({ filters: { existingFilesOnly: true } })).nodes.some((n) => n.kind === 'ghost')).toBe(false);
    expect(apply(graph, withSettings({ filters: { orphans: false } })).nodes.some((n) => n.kind === 'note' && n.slug === 'lonely')).toBe(false);
  });

  it('搜索按查询语法过滤，语法错误时不过滤但如实报错', () => {
    const graph = fixture();
    const tagged = apply(graph, withSettings({ filters: { search: 'tag:#AI' } }));
    expect(tagged.queryError).toBeNull();
    expect(tagged.nodes.every((n) => n.kind !== 'note' || n.tags.includes('AI'))).toBe(true);

    const broken = apply(graph, withSettings({ filters: { search: '((a' } }));
    expect(broken.queryError).not.toBeNull();
    expect(broken.nodes.length).toBe(apply(graph, createDefaultGraphSettings()).nodes.length);

    expect(graphQueryNeedsBodies('')).toBe(false);
    expect(graphQueryNeedsBodies('tag:#AI')).toBe(false);
    expect(graphQueryNeedsBodies('file:ferry [series:Ferry]')).toBe(false);
    expect(graphQueryNeedsBodies('content:差距')).toBe(true);
    expect(graphQueryNeedsBodies('line:(a b)')).toBe(true);
    expect(graphQueryNeedsBodies('ferry')).toBe(true);
  });
});

describe('局部图邻域', () => {
  function chain(): KnowledgeGraph {
    return buildKnowledgeGraph({
      items: [
        { slug: 'hub', title: 'Hub', date: '2026-01-01', body: '[[leaf]]' },
        { slug: 'leaf', title: 'Leaf', date: '2026-01-02', body: '[[tail]]' },
        { slug: 'tail', title: 'Tail', date: '2026-01-03', body: '' },
        { slug: 'other', title: 'Other', date: '2026-01-04', body: '' },
      ],
    });
  }
  const ids = (result: { nodes: GraphNode[] }) =>
    result.nodes.map((n) => (n.kind === 'note' || n.kind === 'ghost' ? n.slug : n.id)).sort();

  it('深度 1/2 展开、正/反向链接过滤、深度夹在 1-5 且未知中心返回空', () => {
    const graph = chain();
    expect(ids(localNeighborhood(graph, 'note:hub', { depth: 1, forelinks: true, backlinks: true, interlinks: false }))).toEqual(['hub', 'leaf']);
    expect(ids(localNeighborhood(graph, 'note:hub', { depth: 2, forelinks: true, backlinks: true, interlinks: false }))).toEqual(['hub', 'leaf', 'tail']);
    expect(ids(localNeighborhood(graph, 'note:leaf', { depth: 2, forelinks: false, backlinks: true, interlinks: false }))).toEqual(['hub', 'leaf']);
    expect(ids(localNeighborhood(graph, 'note:leaf', { depth: 2, forelinks: true, backlinks: false, interlinks: false }))).toEqual(['leaf', 'tail']);
    expect(ids(localNeighborhood(graph, 'note:hub', { depth: 99, forelinks: true, backlinks: true, interlinks: false }))).toEqual(['hub', 'leaf', 'tail']);
    expect(localNeighborhood(graph, 'note:none', { depth: 1, forelinks: true, backlinks: true, interlinks: false }).nodes).toEqual([]);
  });

  it('interlinks 开关与多跳菱形去重', () => {
    const graph = buildKnowledgeGraph({
      items: [
        { slug: 'hub', title: 'Hub', date: '2026-01-01', body: '[[a]] [[b]]' },
        { slug: 'a', title: 'A', date: '2026-01-02', body: '[[b]]' },
        { slug: 'b', title: 'B', date: '2026-01-03', body: '' },
      ],
    });
    const base = { depth: 1, forelinks: true, backlinks: true };
    const off = localNeighborhood(graph, 'note:hub', { ...base, interlinks: false });
    const on = localNeighborhood(graph, 'note:hub', { ...base, interlinks: true });
    expect(off.edges).toHaveLength(2);
    expect(on.edges).toHaveLength(3);
    expect(on.edges.some((e) => e.source === 'note:a' && e.target === 'note:b')).toBe(true);
    expect(off.edges.some((e) => e.source === 'note:a' && e.target === 'note:b')).toBe(false);
  });
});
