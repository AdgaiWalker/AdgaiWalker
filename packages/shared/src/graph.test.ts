import { describe, expect, it } from 'vitest';
import {
  attachmentNodeId,
  buildKnowledgeGraph,
  computeGraphIssues,
  deriveRelatedSlugs,
  extractBodyLinks,
  extractContextualBacklinks,
  extractOutgoingSlugs,
  ghostNodeId,
  graphNeighbors,
  noteNodeId,
  resolveVaultHref,
  stripLinkAnchor,
  tagNodeId,
  type GraphNoteNode,
  type GraphSourceItem,
  type KnowledgeGraph,
} from './graph.js';

const item = (slug: string, body = '', extra: Partial<GraphSourceItem> = {}): GraphSourceItem => ({
  slug, title: slug.toUpperCase(), date: '2026-01-01', summary: `${slug} 摘要`, body, ...extra,
});
const note = (graph: KnowledgeGraph, slug: string): GraphNoteNode => {
  const node = graph.nodes.find((c) => c.id === noteNodeId(slug));
  if (!node || node.kind !== 'note') throw new Error(`missing note node ${slug}`);
  return node;
};

describe('库内链接解析与正文抽边', () => {
  it('stripLinkAnchor 剥掉标题与块锚点', () => {
    expect(stripLinkAnchor('ferry-theory#sin-cos')).toBe('ferry-theory');
    expect(stripLinkAnchor('ferry-theory^block-1')).toBe('ferry-theory');
    expect(stripLinkAnchor(' ferry-theory ')).toBe('ferry-theory');
  });

  it.each([
    ['/tools/resources', null],
    ['/about', null],
    ['/posts/ferry-theory', 'ferry-theory'],
    ['/posts/ferry-theory#head', 'ferry-theory'],
    ['ferry-theory.md', 'ferry-theory'],
    ['https://example.com/posts/x', null],
    ['mailto:a@b.c', null],
    ['//cdn.example.com/x.md', null],
  ] as const)('resolveVaultHref(%s) = %s', (href, expected) => {
    expect(resolveVaultHref(href, '/posts')).toBe(expected);
  });

  it('extractBodyLinks 抽 wiki/库内手写链、剥锚点并区分附件与外链', () => {
    const body = [
      '见 [[ferry-theory|Ferry]] 与 [[fear-as-fuel]]。',
      '[[ferry-theory#sin-cos]] 也算整篇。',
      '外部 [链接](https://example.com) 与站内 [工具库](/tools/resources) 都不是边。',
      '库内 [手写](/posts/card-table) 是边。',
    ].join('\n');
    expect(extractBodyLinks(body, { browsePath: '/posts' })).toEqual({
      notes: ['ferry-theory', 'fear-as-fuel', 'ferry-theory', 'card-table'],
      attachments: [],
    });
    const attachments = new Map([['skill结构图.png', 'skill结构图.png']]);
    expect(extractBodyLinks('图见 [[skill结构图.png]] 与 ![图](/skill结构图.png)', { browsePath: '/posts', attachments })).toEqual({
      notes: [],
      attachments: ['skill结构图.png', 'skill结构图.png'],
    });
  });
});

describe('建图、局部图与结构体检', () => {
  it('节点 id 唯一、去重边/重复 slug、幽灵/标签/孤立附件及 created 回落', () => {
    const graph = buildKnowledgeGraph({
      items: [item('a', '[[b]] 与 [[b|B]] 重复引用。还有 [[a]] 自环。'), item('b', '')],
      now: '2026-09-14T00:00:00.000Z', seed: 7,
    });
    expect(graph.edges.filter((e) => e.kind === 'link')).toEqual([{ source: noteNodeId('a'), target: noteNodeId('b'), kind: 'link' }]);
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length);
    expect([graph.seed, graph.generatedAt]).toEqual([7, '2026-09-14T00:00:00.000Z']);

    const ghostGraph = buildKnowledgeGraph({ items: [item('a', '参见 [[ghost-note]] 与 [[b]]'), item('b', '')] });
    const ghost = ghostGraph.nodes.find((n) => n.kind === 'ghost');
    expect(ghost?.id).toBe(ghostNodeId('ghost-note'));
    expect(ghost?.inDegree).toBe(1);
    expect(ghost?.linkDegree).toBe(1);
    expect(ghostGraph.nodes.filter((n) => n.slug === 'b')).toHaveLength(1);

    const tagGraph = buildKnowledgeGraph({ items: [item('a', '', { tags: ['AI'] }), item('b', '[[a]]', { tags: ['AI'] })] });
    expect(tagGraph.nodes.find((n) => n.id === tagNodeId('AI'))?.inDegree).toBe(2);
    expect(note(tagGraph, 'a')).toMatchObject({ linkDegree: 1, totalDegree: 2, inDegree: 1, outDegree: 1 });

    const attachGraph = buildKnowledgeGraph({ items: [item('a', '')], attachments: ['content/log/微信支付码.jpg'] });
    expect(attachGraph.nodes.find((n) => n.id === attachmentNodeId('content/log/微信支付码.jpg'))?.totalDegree).toBe(0);

    const dupGraph = buildKnowledgeGraph({ items: [item('a', '', { title: '第一个' }), item('a', '', { title: '第二个' })] });
    expect(dupGraph.nodes.filter((n) => n.kind === 'note')).toHaveLength(1);
    expect(note(dupGraph, 'a').title).toBe('第一个');
    expect(note(buildKnowledgeGraph({ items: [item('a', '', { date: '2026-07-22' })] }), 'a').created).toBe('2026-07-22');
  });

  it('graphNeighbors 无向展开深度 1–5 并在未知节点返回空', () => {
    const graph = buildKnowledgeGraph({ items: [item('a', '[[b]]'), item('b', '[[c]]'), item('c', ''), item('lonely', '')] });
    expect(graphNeighbors(graph, noteNodeId('b'), 1).nodes.map((n) => n.id).sort()).toEqual([noteNodeId('a'), noteNodeId('b'), noteNodeId('c')].sort());
    const two = graphNeighbors(graph, noteNodeId('c'), 2).nodes.map((n) => n.id);
    expect(two).toContain(noteNodeId('a'));
    expect(two).not.toContain(noteNodeId('lonely'));
    expect(graphNeighbors(graph, noteNodeId('a'), 99).depth).toBe(5);
    expect(graphNeighbors(graph, noteNodeId('a'), 0).depth).toBe(1);
    expect(graphNeighbors(graph, noteNodeId('nope'), 1).nodes).toEqual([]);
  });

  it('computeGraphIssues 报出孤岛、坏链、无互链主题线与孤立附件', () => {
    const graph = buildKnowledgeGraph({
      items: [item('hub', '[[leaf]]'), item('leaf', ''), item('lonely', ''), item('p1', '', { series: '线A' }), item('p2', '', { series: '线A' })],
      attachments: ['孤图.png'],
    });
    const issues = computeGraphIssues(graph);
    expect(issues.filter((i) => i.kind === 'orphan').map((i) => i.slug).sort()).toEqual(['lonely', 'p1', 'p2']);
    expect(issues.find((i) => i.kind === 'one-way-link')?.detail).toContain('hub → leaf');
    const series = issues.find((i) => i.kind === 'series-without-links');
    expect(series?.title).toBe('线A');
    expect(series?.members?.sort()).toEqual(['p1', 'p2']);
    expect(issues.find((i) => i.kind === 'attachment-orphan')?.title).toBe('孤图.png');
  });
});

describe('关联派生与原句语境反向链接', () => {
  it('deriveRelatedSlugs 聚合去重并支持排除项', () => {
    const corpus = [
      { slug: 'old-essay', body: '正文提到 [[old-essay]] 自环和 [[ghost]] 幽灵。', related: ['legacy-ref', 'missing-ref'] },
      { slug: 'new-essay', body: '承接自 [[old-essay|旧文]]，并参考 [工具](/posts/legacy-ref)。', related: ['old-essay'] },
      { slug: 'legacy-ref', body: '' },
      { slug: 'neighbor-prev', body: '[[old-essay]]' },
    ];
    expect(deriveRelatedSlugs(corpus, 'old-essay')).toEqual(['new-essay', 'neighbor-prev', 'legacy-ref']);
    expect(deriveRelatedSlugs(corpus, 'new-essay')).toEqual(['old-essay', 'legacy-ref']);
    expect(deriveRelatedSlugs(corpus, 'unknown-slug')).toEqual([]);
    expect(deriveRelatedSlugs(corpus, 'old-essay', { excludeSlugs: new Set(['neighbor-prev', 'legacy-ref']) })).toEqual(['new-essay']);
  });

  it('extractOutgoingSlugs 与 extractContextualBacklinks 边界一致', () => {
    const corpus = [
      { slug: 'target', body: '主动引用 [[ref-a]]，自环 [[target]]，未成篇 [[ghost]]。', related: ['ref-b', 'missing'] },
      { slug: 'ref-a', body: '第一段无关。\n\n这里引用了 **[[target|目标核心]]** 并配了 `代码` 和 [外链](https://example.com)。' },
      { slug: 'ref-b', body: '- 第一项\n- 第二项提到 [目标](/posts/target) 的落地做法\n- 第三项' },
      { slug: 'long-cite', body: `${'这是一段很长的前情铺垫内容用来测试超长自然段截取时是否会保留真正的引用位置并且不超过一百二十字的硬上限。'.repeat(2)}最后在这里明确提及 [[target|关键方法]] 的落地实践与检验标准。` },
    ];
    expect(extractOutgoingSlugs(corpus, 'target')).toEqual(['ref-a', 'ref-b']);
    expect(extractOutgoingSlugs(corpus, 'target', { excludeSlugs: new Set(['ref-a']) })).toEqual(['ref-b']);
    expect(extractOutgoingSlugs(corpus, 'ref-a')).toEqual(['target']);
    expect(extractOutgoingSlugs(corpus, 'unknown')).toEqual([]);

    const backlinks = extractContextualBacklinks(corpus, 'target', { excludeSlugs: new Set(['ref-b']) });
    expect(backlinks.map((b) => b.slug)).toEqual(['ref-a', 'long-cite']);
    expect(backlinks[0]!.snippet).toBe('这里引用了 目标核心 并配了 代码 和 外链。');
    expect(backlinks[1]!.snippet.length).toBeLessThanOrEqual(120);
    expect(backlinks[1]!.snippet).toContain('关键方法');
    expect(extractContextualBacklinks(corpus, 'target').find((b) => b.slug === 'ref-b')?.snippet).toBe('第二项提到 目标 的落地做法');
  });
});
