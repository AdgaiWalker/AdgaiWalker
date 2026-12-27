/**
 * 知识图谱查询与缓存索引不变量属性测试（P13, P21）。
 */
import { describe, expect, it } from 'vitest';
import {
  buildKnowledgeGraph,
  deriveRelatedSlugs,
  evaluateGraphQuery,
  extractContextualBacklinks,
  findGraphNode,
  graphNeighbors,
  noteNodeId,
  parseGraphQuery,
  type GraphQueryDoc,
} from '../graph.js';
import { createRng } from './test-helpers.js';

describe('Property-Based Invariants: Knowledge Graph & Query', () => {
  it('P13: evaluateGraphQuery 范围算子（line/block/section/task）不泄露标题/slug，且 parseGraphQuery 对模糊输入零抛错', () => {
    const rng = createRng(0x9a4f01);
    const chars = 'ab()-"/:[]OR \t\n\\';
    for (let i = 0; i < 150; i += 1) {
      const len = rng.int(0, 32);
      const fuzz = Array.from({ length: len }, () => chars[rng.int(0, chars.length - 1)]!).join('');
      expect(() => parseGraphQuery(fuzz)).not.toThrow();
    }

    for (let i = 0; i < 100; i += 1) {
      const titleToken = `TITLEONLY${i}`;
      const bodyToken = `BODYWORD${i}`;
      const doc: GraphQueryDoc = {
        id: `note:slug-${i}`,
        kind: 'note',
        slug: `slug-${i}-${titleToken}`,
        title: `Header ${titleToken}`,
        path: `content/log/slug-${i}.md`,
        body: `first line ${bodyToken}\n\n- [ ] task ${bodyToken}`,
        tags: [titleToken],
        tag: '',
        props: {},
      };
      for (const scope of ['line', 'block', 'section', 'task', 'task-todo'] as const) {
        const parsedLeak = parseGraphQuery(`${scope}:(${titleToken} ${bodyToken})`);
        expect(parsedLeak.ok).toBe(true);
        if (parsedLeak.ok) {
          expect(evaluateGraphQuery(parsedLeak.query, doc), `${scope} leaked title/slug/tag`).toBe(false);
        }
        const parsedHit = parseGraphQuery(`${scope}:${bodyToken}`);
        expect(parsedHit.ok).toBe(true);
        if (parsedHit.ok) {
          expect(evaluateGraphQuery(parsedHit.query, doc)).toBe(true);
        }
      }
    }

    const statefulDoc: GraphQueryDoc = {
      id: 'note:regex-stateless',
      kind: 'note',
      slug: 'regex-stateless',
      title: 'Regex Stateless',
      path: 'content/log/regex-stateless.md',
      body: 'alpha beta gamma',
      tags: [],
      tag: '',
      props: {},
    };
    for (const flags of ['g', 'gi', 'y'] as const) {
      const node = {
        kind: 'match' as const,
        field: 'content' as const,
        raw: 'alpha',
        mode: 'regex' as const,
        caseSensitive: false,
        flags,
      };
      expect(evaluateGraphQuery(node, statefulDoc)).toBe(true);
      expect(evaluateGraphQuery(node, statefulDoc)).toBe(true);
      expect(evaluateGraphQuery(node, statefulDoc)).toBe(true);
    }
  });

  it('P21: 知识图谱核心不变量（ID 唯一、无自环、握手定理 ∑in = ∑out = |E|）与缓存索引查询完全等价', () => {
    const rng = createRng(0x68a901);
    for (let trial = 0; trial < 80; trial += 1) {
      const n = rng.int(2, 12);
      const slugs = Array.from({ length: n }, (_, idx) => `n-${idx}`);
      const items = slugs.map((slug) => {
        const targets = Array.from({ length: rng.int(0, 4) }, () =>
          rng.bool(0.8) ? `[[${rng.pick(slugs)}]]` : `[[ghost-${rng.int(1, 3)}]]`,
        );
        return {
          slug,
          title: slug.toUpperCase(),
          date: '2026-12-01',
          summary: `summary ${slug}`,
          body: targets.join(' '),
          tags: rng.bool(0.5) ? ['tA'] : ['tB'],
        };
      });

      const graph = buildKnowledgeGraph({ items });
      expect(new Set(graph.nodes.map((node) => node.id)).size).toBe(graph.nodes.length);
      const edgeKeys = new Set<string>();
      for (const edge of graph.edges) {
        expect(edge.source).not.toBe(edge.target);
        const key = `${edge.source}\0${edge.target}\0${edge.kind}`;
        expect(edgeKeys.has(key)).toBe(false);
        edgeKeys.add(key);
      }
      const sumIn = graph.nodes.reduce((s, node) => s + node.inDegree, 0);
      const sumOut = graph.nodes.reduce((s, node) => s + node.outDegree, 0);
      expect(sumIn).toBe(graph.edges.length);
      expect(sumOut).toBe(graph.edges.length);

      const pickSlug = rng.pick(slugs);
      const id = noteNodeId(pickSlug);
      expect(findGraphNode(graph, id)).toBe(graph.nodes.find((node) => node.id === id));
      const n1 = graphNeighbors(graph, id, 1);
      const n2 = graphNeighbors(graph, id, 1);
      expect(n1).toEqual(n2);

      const freshItems = items.map((x) => ({ ...x }));
      expect(deriveRelatedSlugs(items, pickSlug)).toEqual(deriveRelatedSlugs(freshItems, pickSlug));
      expect(extractContextualBacklinks(items, pickSlug)).toEqual(
        extractContextualBacklinks(freshItems, pickSlug),
      );
    }

    const mutableItems = [
      { slug: 'm-a', body: 'see [[m-b]]' },
      { slug: 'm-b', body: '' },
      { slug: 'm-c', body: '' },
    ];
    expect(deriveRelatedSlugs(mutableItems, 'm-a')).toEqual(['m-b']);
    mutableItems[0]!.body = 'see [[m-c]]';
    expect(deriveRelatedSlugs(mutableItems, 'm-a')).toEqual(['m-c']);
    mutableItems[2] = { slug: 'm-c', body: 'back to [[m-b]]' };
    expect(deriveRelatedSlugs(mutableItems, 'm-b')).toEqual(['m-c']);

    const mutableGraph = buildKnowledgeGraph({
      items: [
        { slug: 'g-1', title: 'G1', date: '2026-12-01', summary: 's1', body: '[[g-2]]' },
        { slug: 'g-2', title: 'G2', date: '2026-12-01', summary: 's2', body: '' },
      ],
    });
    expect(findGraphNode(mutableGraph, noteNodeId('g-1'))?.id).toBe(noteNodeId('g-1'));
    const g2Node = mutableGraph.nodes[1]!;
    mutableGraph.nodes[0] = { ...mutableGraph.nodes[0]!, id: 'note:g-renamed', slug: 'g-renamed' } as typeof g2Node;
    expect(findGraphNode(mutableGraph, noteNodeId('g-1'))).toBeUndefined();
    const replacedNodes = mutableGraph.nodes.filter((node) => node.id !== 'note:g-renamed');
    mutableGraph.nodes = replacedNodes;
    expect(findGraphNode(mutableGraph, 'note:g-renamed')).toBeUndefined();
  });
});
