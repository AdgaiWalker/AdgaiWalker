import { describe, expect, it } from 'vitest';
import { evaluateGraphQuery, parseGraphQuery, type GraphQueryDoc } from './graph-query.js';

function doc(overrides: Partial<GraphQueryDoc> = {}): GraphQueryDoc {
  return {
    id: 'note:ferry-theory',
    kind: 'note',
    slug: 'ferry-theory',
    title: 'Ferry · 差距驱动行动',
    path: 'content/log/ferry-theory.md',
    body: '## 两个视图\n\ncos 是模糊区，sin 是具体任务。\n\n- [ ] 读一遍 subtraction-dialogue\n',
    tags: ['AI', '方法论'],
    tag: '',
    props: { hall: 'showcase', type: 'project', series: 'Ferry', seriesOrder: 1, level: 'AI-4', empty: '' },
    ...overrides,
  };
}

function match(query: string, target: GraphQueryDoc = doc()): boolean {
  const parsed = parseGraphQuery(query);
  if (!parsed.ok) throw new Error(`解析失败：${query} → ${parsed.error}`);
  return evaluateGraphQuery(parsed.query, target);
}

describe('Obsidian 图谱查询', () => {
  it.each(['   ', '((a', 'tag:', '"未闭合'])('非法查询 %s 返回 ok=false 不抛错', (bad) => {
    expect(parseGraphQuery(bad).ok).toBe(false);
  });

  it('AND / OR / 括号组合成正确 AST 结构', () => {
    const parsed = parseGraphQuery('a b OR c');
    expect(parsed.ok && parsed.query.kind).toBe('or');
  });

  it.each([
    // 裸词与大小写
    ['ferry', true],
    ['FERRY', true],
    ['submarine', false],
    ['match-case:Ferry', true],
    ['match-case:FERRY', false],
    ['ignore-case:FERRY', true],
    // 字段操作符
    ['file:ferry-theory', true],
    ['file:两个视图', false],
    ['content:两个视图', true],
    ['content:ferry-theory', false],
    ['path:content/log', true],
    ['path:"content/log/ferry-theory.md"', true],
    ['path:nope', false],
    ['tag:#AI', true],
    ['tag:AI', true],
    ['tag:不存在', false],
    // 属性查询
    ['[series]', true],
    ['[nope]', false],
    ['[series:Ferry]', true],
    ['[series:ferry]', true],
    ['[empty:null]', true],
    ['[series:null]', false],
    ['[seriesOrder:<3]', true],
    ['[seriesOrder:>3]', false],
    ['[seriesOrder:<abc]', false],
    // 范围与任务操作符
    ['line:(cos sin)', true],
    ['line:(cos 读一遍)', false],
    ['section:(cos 读一遍)', true],
    ['block:(cos sin)', true],
    ['block:(cos 读一遍)', false],
    ['task:读一遍', true],
    ['task-todo:读一遍', true],
    ['task-done:读一遍', false],
    // 正则（含非法正则安全失败）
    ['/\\(cos\\)?|sin/', true],
    ['/[unclosed/', false],
    // 否定与逻辑组合
    ['-path:content/log', false],
    ['-content:两个视图', false],
    ['-content:不存在的词', true],
    ['cos sin', true],
    ['cos 不存在的词', false],
    ['不存在的词 OR sin', true],
    ['(cos OR 不存在的词) sin', true],
    ['(cos OR 不存在的词) 也不存在', false],
  ] as const)('查询 %s -> %s', (query, expected) => {
    expect(match(query)).toBe(expected);
  });
});
