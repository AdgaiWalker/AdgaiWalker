/**
 * 图谱查询语法（Obsidian Search 语法解析 + AST 求值，纯函数、无 IO）。
 */
import type { GraphNodeKind } from './graph-types.js';

export const GRAPH_QUERY_OPERATORS = [
  'file', 'path', 'content', 'tag',
  'line', 'block', 'section', 'task', 'task-todo', 'task-done',
  'match-case', 'ignore-case',
] as const;

export type GraphQueryOperator = (typeof GRAPH_QUERY_OPERATORS)[number];
export type GraphQueryField = 'any' | 'file' | 'path' | 'content' | 'tag';
export type GraphQueryScope = 'line' | 'block' | 'section' | 'task' | 'task-todo' | 'task-done';

export type GraphQueryNode =
  | { kind: 'and'; children: GraphQueryNode[] }
  | { kind: 'or'; children: GraphQueryNode[] }
  | { kind: 'not'; child: GraphQueryNode }
  | { kind: 'match'; field: GraphQueryField; raw: string; mode: 'text' | 'phrase' | 'regex'; caseSensitive: boolean; flags?: string }
  | { kind: 'property'; name: string; op: 'exists' | 'null' | 'eq' | 'lt' | 'gt'; value: string; caseSensitive: boolean }
  | { kind: 'scope'; scope: GraphQueryScope; child: GraphQueryNode };

export type GraphQueryDoc = {
  id: string;
  kind: GraphNodeKind;
  slug: string;
  title: string;
  path: string;
  body: string;
  tags: readonly string[];
  tag: string;
  props: Record<string, string | number | null>;
};

export type GraphQueryParseResult = { ok: true; query: GraphQueryNode } | { ok: false; error: string };
export class GraphQuerySyntaxError extends Error {}

const OPERATORS = new Set<string>(GRAPH_QUERY_OPERATORS);
const FIELD_OPERATORS = new Set(['file', 'path', 'content', 'tag']);
const SCOPE_OPERATORS = new Set(['line', 'block', 'section', 'task', 'task-todo', 'task-done']);

type Token =
  | { type: 'word'; value: string }
  | { type: 'phrase'; value: string }
  | { type: 'regex'; value: string; flags: string }
  | { type: 'property'; value: string }
  | { type: 'operator'; value: GraphQueryOperator }
  | { type: 'not' }
  | { type: 'or' }
  | { type: 'paren-open' }
  | { type: 'paren-close' };

function readDelimited(input: string, start: number, closeChar: string, unescape: boolean): { value: string; end: number } | null {
  let out = '';
  for (let i = start + 1; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === '\\' && i + 1 < input.length) {
      out += unescape ? input[i + 1]! : ch + input[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === closeChar) return { value: out, end: i + 1 };
    out += ch;
  }
  return null;
}

function readBracketed(input: string, start: number): { value: string; end: number } {
  let depth = 0;
  let quote = false;
  for (let i = start; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']' && --depth === 0) return { value: input.slice(start + 1, i), end: i + 1 };
  }
  throw new GraphQuerySyntaxError('方括号没有闭合');
}

export function tokenizeGraphQuery(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  outer: while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '(' || ch === ')' || ch === '-') {
      tokens.push({ type: ch === '(' ? 'paren-open' : ch === ')' ? 'paren-close' : 'not' });
      i += 1;
      continue;
    }
    if (ch === '[') {
      const read = readBracketed(input, i);
      tokens.push({ type: 'property', value: read.value });
      i = read.end;
      continue;
    }
    if (ch === '"') {
      const read = readDelimited(input, i, '"', true);
      if (!read) throw new GraphQuerySyntaxError('引号没有闭合');
      tokens.push({ type: 'phrase', value: read.value });
      i = read.end;
      continue;
    }
    if (ch === '/') {
      const read = readDelimited(input, i, '/', false);
      if (read) {
        let j = read.end;
        let flags = '';
        while (j < input.length && /[imsu]/.test(input[j]!)) flags += input[j++]!;
        tokens.push({ type: 'regex', value: read.value, flags });
        i = j;
        continue;
      }
    }
    const start = i;
    while (i < input.length && !(/\s/.test(input[i]!) || input[i] === '(' || input[i] === ')')) {
      if (input[i] === ':' && OPERATORS.has(input.slice(start, i))) {
        tokens.push({ type: 'operator', value: input.slice(start, i) as GraphQueryOperator });
        i += 1;
        continue outer;
      }
      i += 1;
    }
    const word = input.slice(start, i);
    if (!word) throw new GraphQuerySyntaxError(`无法解析的位置：${input.slice(i, i + 8)}`);
    tokens.push(word === 'OR' ? { type: 'or' } : { type: 'word', value: word });
  }
  return tokens;
}

function mapAst(node: GraphQueryNode, patch: (leaf: GraphQueryNode) => GraphQueryNode): GraphQueryNode {
  switch (node.kind) {
    case 'and':
    case 'or':
      return { ...node, children: node.children.map((child) => mapAst(child, patch)) };
    case 'not':
    case 'scope':
      return { ...node, child: mapAst(node.child, patch) };
    default:
      return patch(node);
  }
}

function parsePropertyToken(raw: string): GraphQueryNode {
  const trimmed = raw.trim();
  if (!trimmed) throw new GraphQuerySyntaxError('属性名为空');
  const cut = trimmed.indexOf(':');
  if (cut === -1) return { kind: 'property', name: trimmed, op: 'exists', value: '', caseSensitive: false };
  const name = trimmed.slice(0, cut).trim();
  let value = trimmed.slice(cut + 1).trim();
  if (!name) throw new GraphQuerySyntaxError('属性名为空');
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
  if (value === '' || value.toLowerCase() === 'null') {
    return { kind: 'property', name, op: 'null', value: '', caseSensitive: false };
  }
  const cmp = /^([<>])\s*(-?\d+(?:\.\d+)?)$/.exec(value);
  if (cmp) return { kind: 'property', name, op: cmp[1] === '<' ? 'lt' : 'gt', value: cmp[2]!, caseSensitive: false };
  return { kind: 'property', name, op: 'eq', value, caseSensitive: false };
}

class Parser {
  private index = 0;
  constructor(private readonly tokens: Token[]) {}
  private peek = () => this.tokens[this.index];
  private next = () => this.tokens[this.index++];

  parse(): GraphQueryNode {
    const node = this.parseOr();
    if (this.index < this.tokens.length) throw new GraphQuerySyntaxError('表达式尾部有多余内容');
    return node;
  }

  private parseOr(): GraphQueryNode {
    const children = [this.parseAnd()];
    while (this.peek()?.type === 'or') {
      this.next();
      children.push(this.parseAnd());
    }
    return children.length === 1 ? children[0]! : { kind: 'or', children };
  }

  private parseAnd(): GraphQueryNode {
    const children: GraphQueryNode[] = [];
    for (let tok = this.peek(); tok && tok.type !== 'or' && tok.type !== 'paren-close'; tok = this.peek()) {
      children.push(this.parseUnary(false));
    }
    if (children.length === 0) throw new GraphQuerySyntaxError('表达式缺少数值');
    return children.length === 1 ? children[0]! : { kind: 'and', children };
  }

  private parseUnary(inOperand: boolean): GraphQueryNode {
    if (this.peek()?.type === 'not') {
      this.next();
      if (inOperand && !this.peek()) throw new GraphQuerySyntaxError('操作符后面没有值');
      return { kind: 'not', child: this.parseUnary(inOperand) };
    }
    const token = this.next();
    if (!token) throw new GraphQuerySyntaxError(inOperand ? '操作符后面没有值' : '表达式意外结束');
    switch (token.type) {
      case 'paren-open': {
        const inner = this.parseOr();
        if (this.next()?.type !== 'paren-close') throw new GraphQuerySyntaxError('括号没有闭合');
        return inner;
      }
      case 'word': return { kind: 'match', field: 'any', raw: token.value, mode: 'text', caseSensitive: false };
      case 'phrase': return { kind: 'match', field: 'any', raw: token.value, mode: 'phrase', caseSensitive: false };
      case 'regex': return { kind: 'match', field: 'any', raw: token.value, mode: 'regex', caseSensitive: false, flags: token.flags };
      case 'property': return parsePropertyToken(token.value);
      case 'operator': {
        const child = this.parseUnary(true);
        const name = token.value;
        if (SCOPE_OPERATORS.has(name)) return { kind: 'scope', scope: name as GraphQueryScope, child };
        if (name === 'match-case' || name === 'ignore-case') {
          const cs = name === 'match-case';
          return mapAst(child, (n) => (n.kind === 'match' || n.kind === 'property' ? { ...n, caseSensitive: cs } : n));
        }
        if (FIELD_OPERATORS.has(name)) {
          return mapAst(child, (n) => (n.kind === 'match' ? { ...n, field: name as GraphQueryField } : n));
        }
        throw new GraphQuerySyntaxError(`未知操作符：${name}`);
      }
      default: throw new GraphQuerySyntaxError('表达式结构非法');
    }
  }
}

export function parseGraphQuery(input: string): GraphQueryParseResult {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: '空查询' };
  try {
    const tokens = tokenizeGraphQuery(trimmed);
    return tokens.length ? { ok: true, query: new Parser(tokens).parse() } : { ok: false, error: '空查询' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '语法错误' };
  }
}

const includesText = (haystack: string, needle: string, cs: boolean): boolean =>
  Boolean(needle) && (cs ? haystack.includes(needle) : haystack.toLowerCase().includes(needle.toLowerCase()));

function fieldHaystack(doc: GraphQueryDoc, field: GraphQueryField): string {
  if (field === 'file') return `${doc.slug}\n${doc.title}`;
  if (field === 'path') return doc.path;
  if (field === 'content') return doc.body;
  if (field === 'tag') return doc.tags.join('\n');
  return `${doc.slug}\n${doc.title}\n${doc.body}\n${doc.tags.join('\n')}\n${doc.tag}`;
}

function segmentsFor(body: string, scope: GraphQueryScope): string[] {
  if (scope === 'line') return body.split('\n');
  if (scope === 'block') return body.split(/\n\s*\n/);
  if (scope === 'section') {
    const sections: string[] = [];
    let current: string[] = [];
    for (const line of body.split('\n')) {
      if (/^#{1,6}\s/.test(line) && current.length) {
        sections.push(current.join('\n'));
        current = [];
      }
      current.push(line);
    }
    sections.push(current.join('\n'));
    return sections;
  }
  const re = scope === 'task' ? /^\s*[-*+]\s+\[[ xX]\]/ : scope === 'task-todo' ? /^\s*[-*+]\s+\[ \]/ : /^\s*[-*+]\s+\[[xX]\]/;
  return body.split('\n').filter((line) => re.test(line));
}

function matchesProperty(doc: GraphQueryDoc, node: Extract<GraphQueryNode, { kind: 'property' }>): boolean {
  const present = Object.prototype.hasOwnProperty.call(doc.props, node.name);
  const value = doc.props[node.name];
  if (node.op === 'exists') return present && value !== undefined;
  if (node.op === 'null') return present && (value === null || value === '');
  if (!present || value === null || value === undefined) return false;
  if (node.op === 'eq') {
    if (Array.isArray(value)) return value.some((entry) => includesText(String(entry), node.value, node.caseSensitive));
    return node.caseSensitive ? String(value) === node.value : String(value).toLowerCase() === node.value.toLowerCase();
  }
  const left = Number(value);
  const right = Number(node.value);
  return !Number.isNaN(left) && !Number.isNaN(right) && (node.op === 'lt' ? left < right : left > right);
}

const compiledRegexCache = new WeakMap<GraphQueryNode, RegExp | null>();

function getCompiledRegex(node: Extract<GraphQueryNode, { kind: 'match' }>): RegExp | null {
  const cached = compiledRegexCache.get(node);
  if (cached !== undefined) return cached;
  let compiled: RegExp | null;
  try {
    compiled = new RegExp(
      node.raw,
      (node.flags ?? '').replace(/[igy]/g, '') + (node.caseSensitive ? '' : 'i'),
    );
  } catch {
    compiled = null;
  }
  compiledRegexCache.set(node, compiled);
  return compiled;
}

function evalNode(node: GraphQueryNode, doc: GraphQueryDoc, scopedSegment: string | null): boolean {
  switch (node.kind) {
    case 'and': return node.children.every((child) => evalNode(child, doc, scopedSegment));
    case 'or': return node.children.some((child) => evalNode(child, doc, scopedSegment));
    case 'not': return !evalNode(node.child, doc, scopedSegment);
    case 'property': return matchesProperty(doc, node);
    case 'scope': {
      const sourceBody = scopedSegment ?? doc.body;
      const segments = segmentsFor(sourceBody, node.scope);
      return segments.length > 0 && segments.some((segment) => evalNode(node.child, doc, segment));
    }
    case 'match': {
      const haystack =
        scopedSegment !== null && (node.field === 'any' || node.field === 'content')
          ? scopedSegment
          : fieldHaystack(doc, node.field);
      const needle = node.field === 'tag' ? node.raw.replace(/^#/, '') : node.raw;
      if (node.mode === 'regex') {
        const re = getCompiledRegex(node);
        return re ? re.test(haystack) : false;
      }
      return includesText(haystack, needle, node.caseSensitive);
    }
  }
}

export function evaluateGraphQuery(node: GraphQueryNode, doc: GraphQueryDoc): boolean {
  return evalNode(node, doc, null);
}
