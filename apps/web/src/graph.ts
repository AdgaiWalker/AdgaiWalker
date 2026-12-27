/**
 * 图谱数据门面 — 绑定 gen 产物，向页面暴露知识图谱与按需加载的正文索引。
 * 运行时只读 `generated/graph.json`（禁止在 web 里做 fs / 直连内容目录）。
 * 产物契约见 docs/PRD-KNOWLEDGE-GRAPH.md §5.1。
 */
import type { KnowledgeGraph } from '@walker/shared/graph';
import graphData from './generated/graph.json';

const graph = graphData as unknown as KnowledgeGraph;

export function getKnowledgeGraph(): KnowledgeGraph {
  return graph;
}

/** slug -> 正文：仅在查询语法包含正文/作用域/全文检索条件时按需懒加载。 */
export function loadGraphBodies(): Promise<Record<string, string>> {
  return import('./content-bodies').then((m) => m.getAllPostBodies());
}
