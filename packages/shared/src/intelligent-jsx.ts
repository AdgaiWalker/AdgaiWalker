/**
 * Intelligent JSX v2 — 对标 OpenAI Intelligent UI 架构的零依赖安全声明式编译器与纯 AST 解释器。
 *
 * 设计铁律：
 * - 零 eval / new Function / React / Node I/O / 任意 HTML 或 SVG 字符串
 * - 封闭表达式语言：禁止成员访问（.prop）、下标（[i]）、展开（...x）、任意函数调用与全局对象
 * - 声明严格有向无环（derived 仅能引用此前已声明的 state / derived）
 * - Literal-only 安全导航：<Cite slug="..." /> 与 openPost("...") 强核验 citableTitles；
 *   openUrl("...") 仅接受编译期静态 https:/http: 字面量，用户输入绝不能拼接进 URL
 * - 流式安全自动闭合（allowPartial）：仅闭合已完整的开标签，丢弃未收尾表达式/残缺属性/半截处理器
 * - 有界评估预算（opBudget <= 2000，字符串 <= 1200），防渲染 DoS
 */
import { isRecord } from './guards.js';

const INLINE_LATEX_ARROW_RE = /\$\s*\\(rightarrow|to|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow)\s*\$/g;
const LATEX_ARROW_MAP: Readonly<Record<string, string>> = {
  rightarrow: '→',
  to: '→',
  Rightarrow: '⇒',
  leftarrow: '←',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
};

function normalizeInlineLatexArrows(text: string): string {
  if (!text.includes('$\\') && !text.includes('$ \\')) return text;
  return text.replace(INLINE_LATEX_ARROW_RE, (_match, name: string) => LATEX_ARROW_MAP[name] ?? '→');
}

export type JsxPrimitiveValue = string | number | boolean;

export type JsxBinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '==='
  | '!=='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||';

export type JsxHelperFn = 'min' | 'max' | 'round' | 'floor' | 'ceil' | 'abs' | 'clamp' | 'fmt';

export type JsxExprAst =
  | { kind: 'lit'; value: JsxPrimitiveValue }
  | { kind: 'ident'; name: string }
  | { kind: 'unary'; op: '!' | '-'; arg: JsxExprAst }
  | { kind: 'binary'; op: JsxBinaryOp; left: JsxExprAst; right: JsxExprAst }
  | { kind: 'ternary'; cond: JsxExprAst; whenTrue: JsxExprAst; whenFalse: JsxExprAst }
  | { kind: 'template'; parts: Array<string | JsxExprAst> }
  | { kind: 'call'; fn: JsxHelperFn; args: JsxExprAst[] };

export type JsxActionAst =
  | { kind: 'set'; stateKey: string; value: JsxExprAst }
  | { kind: 'setFromEvent'; stateKey: string }
  | { kind: 'batch'; actions: JsxActionAst[] }
  | { kind: 'ask'; prompt: JsxExprAst }
  | { kind: 'copy'; text: JsxExprAst }
  | { kind: 'openPost'; slug: string; title: string }
  | { kind: 'openUrl'; url: string };

export const JSX_ALLOWED_TAGS = [
  'Stack',
  'Row',
  'Grid',
  'Box',
  'Divider',
  'Heading',
  'Text',
  'Badge',
  'Metric',
  'Progress',
  'Bar',
  'Slider',
  'Checkbox',
  'Select',
  'Option',
  'Button',
  'Flow',
  'Node',
  'Copy',
  'Cite',
] as const;

export type JsxAllowedTag = (typeof JSX_ALLOWED_TAGS)[number];

const ALLOWED_TAG_SET = new Set<string>(JSX_ALLOWED_TAGS);
const VOID_TAGS = new Set<string>(['Divider', 'Metric', 'Progress', 'Bar', 'Slider', 'Checkbox', 'Copy', 'Cite']);
const ALLOWED_HELPERS = new Set<string>(['min', 'max', 'round', 'floor', 'ceil', 'abs', 'clamp', 'fmt']);
const ALLOWED_BINARY_OPS = new Set<string>([
  '+',
  '-',
  '*',
  '/',
  '%',
  '===',
  '!==',
  '<',
  '<=',
  '>',
  '>=',
  '&&',
  '||',
]);
const FORBIDDEN_IDENTS = new Set<string>([
  'window',
  'document',
  'globalThis',
  'global',
  'process',
  'eval',
  'Function',
  'constructor',
  'prototype',
  '__proto__',
  'Object',
  'Array',
  'Reflect',
  'Proxy',
  'fetch',
  'XMLHttpRequest',
  'localStorage',
  'sessionStorage',
  'cookie',
  'import',
  'require',
]);
const FORBIDDEN_SOURCE_RE =
  /\b(?:import|export|function|class|new|eval|window|document|globalThis|__proto__|constructor|prototype|process|fetch)\b/;
const UNSAFE_HTML_RE = /<\s*(?:script|svg|iframe|object|embed|style|link|meta)\b/i;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type JsxPropValue =
  | { kind: 'expr'; expr: JsxExprAst }
  | { kind: 'action'; action: JsxActionAst }
  | { kind: 'bool'; value: true }
  | { kind: 'str'; value: string };

export type JsxNodeAst =
  | { kind: 'text'; value: string }
  | { kind: 'expr'; expr: JsxExprAst }
  | { kind: 'elem'; tag: JsxAllowedTag; props: Record<string, JsxPropValue>; children: JsxNodeAst[] }
  | { kind: 'when'; cond: JsxExprAst; child: JsxNodeAst }
  | { kind: 'branch'; cond: JsxExprAst; whenTrue: JsxNodeAst; whenFalse: JsxNodeAst };

export interface JsxStateDecl {
  name: string;
  setter: string;
  initial: JsxPrimitiveValue;
}

export interface JsxDerivedDecl {
  name: string;
  expr: JsxExprAst;
}

export interface IntelligentJsxProgram {
  states: JsxStateDecl[];
  derived: JsxDerivedDecl[];
  root: JsxNodeAst;
}

export interface CompileIntelligentJsxOptions {
  citableTitles: ReadonlyMap<string, string>;
  allowPartial?: boolean;
  maxDepth?: number;
  maxNodes?: number;
  maxStates?: number;
  maxDerived?: number;
}

export interface CompileIntelligentJsxResult {
  program: IntelligentJsxProgram;
  citations: Array<{ slug: string; title: string }>;
  partial: boolean;
}

const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_NODES = 80;
const DEFAULT_MAX_STATES = 16;
const DEFAULT_MAX_DERIVED = 16;
const MAX_EXPR_DEPTH = 32;
const MAX_STRING_LEN = 1_200;
const MAX_ACTION_BATCH = 6;
const DEFAULT_OP_BUDGET = 2_000;

function isSafeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_HTML_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function clampString(raw: string, maxLen = MAX_STRING_LEN): string {
  const clean = normalizeInlineLatexArrows(raw);
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean;
}

function isIdentSafe(name: string): boolean {
  return IDENT_RE.test(name) && !FORBIDDEN_IDENTS.has(name);
}

/* =========================================================================
 * 词法与表达式解析器（递归下降，严格禁止成员访问/下标/展开/任意调用）
 * ========================================================================= */

type TokKind = 'num' | 'str' | 'tmpl' | 'ident' | 'op' | 'punc' | 'eof';

interface Tok {
  kind: TokKind;
  value: string;
  parts?: Array<string | string>; // for template literal: even index = raw text, odd = expr source
  pos: number;
}

function scanBalancedTemplate(src: string, startQuote: number): { parts: Array<{ isExpr: boolean; text: string }>; end: number } | null {
  const parts: Array<{ isExpr: boolean; text: string }> = [];
  let i = startQuote + 1;
  let chunk = '';
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length) {
      const next = src[i + 1]!;
      chunk += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '' : next;
      i += 2;
      continue;
    }
    if (ch === '$' && src[i + 1] === '{') {
      if (chunk) {
        parts.push({ isExpr: false, text: chunk });
        chunk = '';
      }
      const exprStart = i + 2;
      const exprEnd = findMatchingBrace(src, exprStart - 1);
      if (exprEnd === -1) return null;
      parts.push({ isExpr: true, text: src.slice(exprStart, exprEnd) });
      i = exprEnd + 1;
      continue;
    }
    if (ch === '`') {
      if (chunk) parts.push({ isExpr: false, text: chunk });
      return { parts, end: i + 1 };
    }
    chunk += ch;
    i += 1;
  }
  return null;
}

function findMatchingBrace(src: string, openPos: number): number {
  let depth = 0;
  let i = openPos;
  let quote: '"' | "'" | null = null;
  let inTemplate = false;
  while (i < src.length) {
    const ch = src[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\' && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (ch === '$' && src[i + 1] === '{') {
        const innerEnd = findMatchingBrace(src, i + 1);
        if (innerEnd === -1) return -1;
        i = innerEnd + 1;
        continue;
      }
      if (ch === '`') inTemplate = false;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) return -1;
      i = nl + 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function tokenizeExpr(src: string): { tokens: Tok[]; templateParts: Map<number, Array<{ isExpr: boolean; text: string }>> } | null {
  const tokens: Tok[] = [];
  const templateParts = new Map<number, Array<{ isExpr: boolean; text: string }>>();
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < src.length) {
        const c = src[j]!;
        if (c === '\\' && j + 1 < src.length) {
          const n = src[j + 1]!;
          out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '' : n;
          j += 2;
          continue;
        }
        if (c === q) {
          closed = true;
          j += 1;
          break;
        }
        out += c;
        j += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: 'str', value: out, pos: i });
      i = j;
      continue;
    }
    if (ch === '`') {
      const parsed = scanBalancedTemplate(src, i);
      if (!parsed) return null;
      const tokIdx = tokens.length;
      templateParts.set(tokIdx, parsed.parts);
      tokens.push({ kind: 'tmpl', value: '', pos: i });
      i = parsed.end;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      let seenDot = false;
      while (j < src.length) {
        const c = src[j]!;
        if (/[0-9]/.test(c)) j += 1;
        else if (c === '.' && !seenDot && /[0-9]/.test(src[j + 1] ?? '')) {
          seenDot = true;
          j += 1;
        } else break;
      }
      tokens.push({ kind: 'num', value: src.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j += 1;
      tokens.push({ kind: 'ident', value: src.slice(i, j), pos: i });
      i = j;
      continue;
    }
    // 禁止成员访问 `.`、展开 `...`、下标 `[` / `]`
    if (ch === '.' || ch === '[' || ch === ']') return null;

    const three = src.slice(i, i + 3);
    if (three === '===' || three === '!==') {
      tokens.push({ kind: 'op', value: three, pos: i });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '==' || two === '!=') {
      tokens.push({ kind: 'op', value: two === '==' ? '===' : '!==', pos: i });
      i += 2;
      continue;
    }
    if (two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '=>') {
      tokens.push({ kind: two === '=>' ? 'punc' : 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/%<>!'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }
    if ('()?,:;{}'.includes(ch)) {
      tokens.push({ kind: 'punc', value: ch, pos: i });
      i += 1;
      continue;
    }
    return null;
  }
  tokens.push({ kind: 'eof', value: '', pos: src.length });
  return { tokens, templateParts };
}

class ExprParser {
  private pos = 0;
  private depth = 0;

  constructor(
    private readonly tokens: Tok[],
    private readonly templateParts: Map<number, Array<{ isExpr: boolean; text: string }>>,
    private readonly allowedNames: ReadonlySet<string>,
    private readonly maxDepth: number,
  ) {}

  private peek(): Tok {
    return this.tokens[this.pos] ?? { kind: 'eof', value: '', pos: -1 };
  }

  private next(): Tok {
    const t = this.peek();
    this.pos += 1;
    return t;
  }

  private match(kind: TokKind, value?: string): boolean {
    const t = this.peek();
    if (t.kind === kind && (value === undefined || t.value === value)) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  parseFull(): JsxExprAst | null {
    const node = this.parseTernary();
    if (!node) return null;
    if (this.peek().kind !== 'eof') return null;
    return node;
  }

  private withDepth<T>(fn: () => T | null): T | null {
    this.depth += 1;
    if (this.depth > this.maxDepth + 4) {
      this.depth -= 1;
      return null;
    }
    const res = fn();
    this.depth -= 1;
    return res;
  }

  private parseTernary(): JsxExprAst | null {
    return this.withDepth(() => {
      const cond = this.parseOr();
      if (!cond) return null;
      if (this.match('punc', '?')) {
        const whenTrue = this.parseTernary();
        if (!whenTrue || !this.match('punc', ':')) return null;
        const whenFalse = this.parseTernary();
        if (!whenFalse) return null;
        return { kind: 'ternary', cond, whenTrue, whenFalse };
      }
      return cond;
    });
  }

  private parseOr(): JsxExprAst | null {
    let left = this.parseAnd();
    if (!left) return null;
    while (this.match('op', '||')) {
      const right = this.parseAnd();
      if (!right) return null;
      left = { kind: 'binary', op: '||', left, right };
    }
    return left;
  }

  private parseAnd(): JsxExprAst | null {
    let left = this.parseEquality();
    if (!left) return null;
    while (this.match('op', '&&')) {
      const right = this.parseEquality();
      if (!right) return null;
      left = { kind: 'binary', op: '&&', left, right };
    }
    return left;
  }

  private parseEquality(): JsxExprAst | null {
    let left = this.parseCompare();
    if (!left) return null;
    while (this.peek().kind === 'op' && (this.peek().value === '===' || this.peek().value === '!==')) {
      const op = this.next().value as '===' | '!==';
      const right = this.parseCompare();
      if (!right) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseCompare(): JsxExprAst | null {
    let left = this.parseAdd();
    if (!left) return null;
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '<' ||
        this.peek().value === '<=' ||
        this.peek().value === '>' ||
        this.peek().value === '>=')
    ) {
      const op = this.next().value as '<' | '<=' | '>' | '>=';
      const right = this.parseAdd();
      if (!right) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseAdd(): JsxExprAst | null {
    let left = this.parseMul();
    if (!left) return null;
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value as '+' | '-';
      const right = this.parseMul();
      if (!right) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMul(): JsxExprAst | null {
    let left = this.parseUnary();
    if (!left) return null;
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')
    ) {
      const op = this.next().value as '*' | '/' | '%';
      const right = this.parseUnary();
      if (!right) return null;
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): JsxExprAst | null {
    return this.withDepth(() => {
      if (this.match('op', '!')) {
        const arg = this.parseUnary();
        return arg ? { kind: 'unary', op: '!', arg } : null;
      }
      if (this.match('op', '-')) {
        const arg = this.parseUnary();
        return arg ? { kind: 'unary', op: '-', arg } : null;
      }
      if (this.match('op', '+')) {
        return this.parseUnary();
      }
      return this.parsePrimary();
    });
  }

  private parsePrimary(): JsxExprAst | null {
    const idx = this.pos;
    const t = this.next();
    if (t.kind === 'num') {
      const n = Number(t.value);
      return Number.isFinite(n) ? { kind: 'lit', value: n } : null;
    }
    if (t.kind === 'str') {
      if (UNSAFE_HTML_RE.test(t.value) || /(?:javascript|vbscript|data):/i.test(t.value)) return null;
      return { kind: 'lit', value: clampString(t.value) };
    }
    if (t.kind === 'tmpl') {
      const rawParts = this.templateParts.get(idx) ?? [];
      const parts: Array<string | JsxExprAst> = [];
      for (const part of rawParts) {
        if (!part.isExpr) {
          if (UNSAFE_HTML_RE.test(part.text)) return null;
          parts.push(clampString(part.text));
        } else {
          const parsed = parseSafeExpr(part.text, this.allowedNames, this.maxDepth);
          if (!parsed) return null;
          parts.push(parsed);
        }
      }
      return { kind: 'template', parts };
    }
    if (t.kind === 'punc' && t.value === '(') {
      const inner = this.parseTernary();
      if (!inner || !this.match('punc', ')')) return null;
      return inner;
    }
    if (t.kind === 'ident') {
      if (t.value === 'true') return { kind: 'lit', value: true };
      if (t.value === 'false') return { kind: 'lit', value: false };
      if (this.match('punc', '(')) {
        if (!ALLOWED_HELPERS.has(t.value)) return null;
        const args: JsxExprAst[] = [];
        if (!this.match('punc', ')')) {
          do {
            const arg = this.parseTernary();
            if (!arg || args.length >= 4) return null;
            args.push(arg);
          } while (this.match('punc', ','));
          if (!this.match('punc', ')')) return null;
        }
        return { kind: 'call', fn: t.value as JsxHelperFn, args };
      }
      if (!isIdentSafe(t.value) || !this.allowedNames.has(t.value)) return null;
      return { kind: 'ident', name: t.value };
    }
    return null;
  }
}

function parseSafeExpr(
  src: string,
  allowedNames: ReadonlySet<string>,
  maxDepth: number,
): JsxExprAst | null {
  const trimmed = src.trim();
  if (!trimmed || trimmed.length > 600) return null;
  const lex = tokenizeExpr(trimmed);
  if (!lex) return null;
  return new ExprParser(lex.tokens, lex.templateParts, allowedNames, maxDepth).parseFull();
}

/* =========================================================================
 * 事件处理器 / Action 解析器（严格白名单与 literal-only 安全边界）
 * ========================================================================= */

function splitTopLevelStatements(src: string, sep: ';' | ','): string[] {
  const out: string[] = [];
  let start = 0;
  let paren = 0;
  let brace = 0;
  let quote: '"' | "'" | '`' | null = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (ch === sep && paren === 0 && brace === 0) {
      const part = src.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = src.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function unquoteSingleLiteral(expr: string): string | null {
  const t = expr.trim();
  if (t.length < 2) return null;
  const q = t[0];
  if (q !== '"' && q !== "'") return null;
  if (t[t.length - 1] !== q) return null;
  let out = '';
  for (let i = 1; i < t.length - 1; i += 1) {
    const ch = t[i]!;
    if (ch === '\\' && i + 1 < t.length - 1) {
      const n = t[i + 1]!;
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n;
      i += 1;
      continue;
    }
    if (ch === q) return null;
    out += ch;
  }
  return out;
}

function parseSingleActionCall(
  rawCall: string,
  setterToState: ReadonlyMap<string, string>,
  allowedNames: ReadonlySet<string>,
  eventParamName: string | null,
  citableTitles: ReadonlyMap<string, string>,
  maxDepth: number,
): JsxActionAst | null {
  const m = rawCall.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
  if (!m) return null;
  const fnName = m[1]!;
  const argRaw = m[2]!.trim();

  const setterTarget = setterToState.get(fnName);
  if (setterTarget) {
    if (eventParamName && argRaw === eventParamName) {
      return { kind: 'setFromEvent', stateKey: setterTarget };
    }
    const expr = parseSafeExpr(argRaw, allowedNames, maxDepth);
    if (!expr) return null;
    return { kind: 'set', stateKey: setterTarget, value: expr };
  }

  if (fnName === 'ask') {
    const prompt = parseSafeExpr(argRaw, allowedNames, maxDepth);
    return prompt ? { kind: 'ask', prompt } : null;
  }
  if (fnName === 'copy') {
    const text = parseSafeExpr(argRaw, allowedNames, maxDepth);
    return text ? { kind: 'copy', text } : null;
  }
  if (fnName === 'openPost') {
    // 严格 literal-only：拒绝任何表达式/变量拼接
    const slug = unquoteSingleLiteral(argRaw);
    if (!slug) return null;
    const authTitle = citableTitles.get(slug.trim());
    if (!authTitle) return null;
    return { kind: 'openPost', slug: slug.trim(), title: authTitle };
  }
  if (fnName === 'openUrl') {
    // 严格 literal-only：仅允许编译期静态 https:/http: URL
    const rawUrl = unquoteSingleLiteral(argRaw);
    if (!rawUrl) return null;
    const safeUrl = isSafeHttpUrl(rawUrl);
    return safeUrl ? { kind: 'openUrl', url: safeUrl } : null;
  }
  return null;
}

function parseActionProp(
  rawExpr: string,
  setterToState: ReadonlyMap<string, string>,
  allowedNames: ReadonlySet<string>,
  citableTitles: ReadonlyMap<string, string>,
  maxDepth: number,
): JsxActionAst | null {
  const trimmed = rawExpr.trim();
  if (!trimmed) return null;

  // 直接传 setter：onChange={setBudget}
  const directSetter = setterToState.get(trimmed);
  if (directSetter) {
    return { kind: 'setFromEvent', stateKey: directSetter };
  }

  // 箭头函数：() => expr | () => { stmt1; stmt2; } | (v) => setX(v)
  const arrowMatch = trimmed.match(/^(?:\(\s*([A-Za-z_][A-Za-z0-9_]*)?\s*\)|([A-Za-z_][A-Za-z0-9_]*))\s*=>\s*([\s\S]+)$/);
  if (!arrowMatch) return null;
  const eventParam = arrowMatch[1] || arrowMatch[2] || null;
  const bodyRaw = arrowMatch[3]!.trim();

  if (bodyRaw.startsWith('{') && bodyRaw.endsWith('}')) {
    const inner = bodyRaw.slice(1, -1).trim();
    const stmts = splitTopLevelStatements(inner, ';');
    if (stmts.length === 0 || stmts.length > MAX_ACTION_BATCH) return null;
    const actions: JsxActionAst[] = [];
    for (const stmt of stmts) {
      const act = parseSingleActionCall(stmt, setterToState, allowedNames, eventParam, citableTitles, maxDepth);
      if (!act) return null;
      actions.push(act);
    }
    return actions.length === 1 ? actions[0]! : { kind: 'batch', actions };
  }

  return parseSingleActionCall(bodyRaw, setterToState, allowedNames, eventParam, citableTitles, maxDepth);
}

/* =========================================================================
 * 前导声明解析（useState + derived const）与 JSX 增量解析器
 * ========================================================================= */

function findRootJsxStart(source: string): number {
  let i = 0;
  let quote: '"' | "'" | '`' | null = null;
  while (i < source.length) {
    const ch = source[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < source.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2);
      if (nl === -1) return -1;
      i = nl + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '<' && /[A-Z]/.test(source[i + 1] ?? '')) {
      const lineStart = source.lastIndexOf('\n', i - 1) + 1;
      const prefix = source.slice(lineStart, i).trim();
      if (!prefix || prefix === 'return' || prefix === 'return(' || prefix === '(') {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

function parsePreamble(
  preamble: string,
  maxStates: number,
  maxDerived: number,
  maxDepth: number,
): {
  states: JsxStateDecl[];
  derived: JsxDerivedDecl[];
  setterToState: Map<string, string>;
  allowedNames: Set<string>;
} | null {
  const states: JsxStateDecl[] = [];
  const derived: JsxDerivedDecl[] = [];
  const setterToState = new Map<string, string>();
  const allowedNames = new Set<string>();

  const lines = preamble
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, '').trim())
    .filter((line) => line.length > 0 && line !== 'return' && line !== 'return(' && line !== '(');

  for (const rawLine of lines) {
    const line = rawLine.replace(/;\s*$/, '').trim();
    if (!line) continue;
    const stateMatch = line.match(
      /^const\s*\[\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\]\s*=\s*useState\s*\(([\s\S]+)\)$/,
    );
    if (stateMatch) {
      if (states.length >= maxStates) return null;
      const name = stateMatch[1]!;
      const setter = stateMatch[2]!;
      if (!isIdentSafe(name) || !isIdentSafe(setter) || allowedNames.has(name) || setterToState.has(setter)) {
        return null;
      }
      const initExpr = parseSafeExpr(stateMatch[3]!, new Set<string>(), maxDepth);
      if (!initExpr) return null;
      const initVal = evaluateJsxExpr(initExpr, {}, { ops: 0, maxOps: 128 });
      if (initVal === null) return null;
      states.push({ name, setter, initial: initVal });
      setterToState.set(setter, name);
      allowedNames.add(name);
      continue;
    }

    const derivedMatch = line.match(/^const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/);
    if (derivedMatch) {
      if (derived.length >= maxDerived) return null;
      const name = derivedMatch[1]!;
      if (!isIdentSafe(name) || allowedNames.has(name)) return null;
      const expr = parseSafeExpr(derivedMatch[2]!, allowedNames, maxDepth);
      if (!expr) return null;
      derived.push({ name, expr });
      allowedNames.add(name);
      continue;
    }

    return null;
  }

  return { states, derived, setterToState, allowedNames };
}

class JsxTreeParser {
  private pos = 0;
  private nodeCount = 0;
  private usedPartialRepair = false;
  private skippedInvalidCite = false;

  constructor(
    private readonly src: string,
    private readonly setterToState: ReadonlyMap<string, string>,
    private readonly allowedNames: ReadonlySet<string>,
    private readonly citableTitles: ReadonlyMap<string, string>,
    private readonly allowPartial: boolean,
    private readonly maxDepth: number,
    private readonly maxNodes: number,
    private readonly citations: Map<string, string>,
  ) {}

  didRepair(): boolean {
    return this.usedPartialRepair;
  }

  private skipWs() {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos]!)) this.pos += 1;
  }

  parseRoot(): JsxNodeAst | null {
    this.skipWs();
    if (this.src[this.pos] !== '<') return null;
    const node = this.parseElement(0);
    if (!node) return null;
    if (!this.allowPartial) {
      this.skipWs();
      if (this.pos < this.src.length) return null;
    }
    return node;
  }

  private parseElement(depth: number): JsxNodeAst | null {
    if (depth > this.maxDepth || this.nodeCount >= this.maxNodes) return null;
    if (this.src[this.pos] !== '<') return null;
    const startPos = this.pos;
    let i = this.pos + 1;
    while (i < this.src.length && /[A-Za-z0-9_]/.test(this.src[i]!)) i += 1;
    const tag = this.src.slice(this.pos + 1, i);
    if (!ALLOWED_TAG_SET.has(tag)) return null;
    this.pos = i;

    const props: Record<string, JsxPropValue> = {};
    let selfClosing = false;

    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.pos >= this.src.length) {
        if (this.allowPartial) {
          this.pos = startPos;
          this.usedPartialRepair = true;
          return null;
        }
        return null;
      }
      if (this.src.startsWith('/>', this.pos)) {
        selfClosing = true;
        this.pos += 2;
        break;
      }
      if (this.src[this.pos] === '>') {
        this.pos += 1;
        break;
      }
      let pEnd = this.pos;
      while (pEnd < this.src.length && /[A-Za-z0-9_-]/.test(this.src[pEnd]!)) pEnd += 1;
      const propName = this.src.slice(this.pos, pEnd);
      if (!propName) {
        if (this.allowPartial) {
          this.usedPartialRepair = true;
          return null;
        }
        return null;
      }
      this.pos = pEnd;
      this.skipWs();
      if (this.src[this.pos] !== '=') {
        if (propName === 'checked' || propName === 'disabled' || propName === 'highlight' || propName === 'open') {
          props[propName] = { kind: 'bool', value: true };
          continue;
        }
        if (this.allowPartial) {
          this.usedPartialRepair = true;
          return null;
        }
        return null;
      }
      this.pos += 1; // skip '='
      this.skipWs();
      const vStart = this.src[this.pos];
      if (vStart === '"' || vStart === "'") {
        let j = this.pos + 1;
        let out = '';
        let closed = false;
        while (j < this.src.length) {
          const ch = this.src[j]!;
          if (ch === '\\' && j + 1 < this.src.length) {
            const n = this.src[j + 1]!;
            out += n === 'n' ? '\n' : n === 't' ? '\t' : n;
            j += 2;
            continue;
          }
          if (ch === vStart) {
            closed = true;
            j += 1;
            break;
          }
          out += ch;
          j += 1;
        }
        if (!closed) {
          if (this.allowPartial) {
            this.usedPartialRepair = true;
            return null;
          }
          return null;
        }
        this.pos = j;
        if (!UNSAFE_HTML_RE.test(out) && !/(?:javascript|vbscript|data):/i.test(out)) {
          props[propName] = { kind: 'str', value: clampString(out) };
        } else if (propName === 'url' || propName === 'href') {
          // 拦截不安全 URL 属性
          delete props[propName];
        }
      } else if (vStart === '{') {
        const closeIdx = findMatchingBrace(this.src, this.pos);
        if (closeIdx === -1) {
          if (this.allowPartial) {
            this.usedPartialRepair = true;
            return null;
          }
          return null;
        }
        const inner = this.src.slice(this.pos + 1, closeIdx);
        this.pos = closeIdx + 1;
        if (propName === 'onClick' || propName === 'onChange') {
          const act = parseActionProp(inner, this.setterToState, this.allowedNames, this.citableTitles, this.maxDepth);
          if (!act) return null;
          props[propName] = { kind: 'action', action: act };
        } else {
          const expr = parseSafeExpr(inner, this.allowedNames, this.maxDepth);
          if (!expr) return null;
          props[propName] = { kind: 'expr', expr };
        }
      } else {
        if (this.allowPartial) {
          this.usedPartialRepair = true;
          return null;
        }
        return null;
      }
    }

    // Fail-closed：Cite 必须是静态有效 slug；url 必须是静态安全 https/http URL
    if (tag === 'Cite') {
      const slugProp = props.slug;
      const rawSlug = slugProp?.kind === 'str' ? slugProp.value.trim() : '';
      const authTitle = rawSlug ? this.citableTitles.get(rawSlug) : undefined;
      if (!authTitle) {
        if (!selfClosing) this.skipUntilClose(tag);
        this.skippedInvalidCite = true;
        return null;
      }
      props.title = { kind: 'str', value: authTitle };
      this.citations.set(rawSlug, authTitle);
    }
    if (props.slug && tag !== 'Cite') {
      const rawSlug = props.slug.kind === 'str' ? props.slug.value.trim() : '';
      const authTitle = rawSlug ? this.citableTitles.get(rawSlug) : undefined;
      if (authTitle) {
        props.titleRef = { kind: 'str', value: authTitle };
        this.citations.set(rawSlug, authTitle);
      } else {
        delete props.slug;
      }
    }
    if (props.url) {
      const safe = props.url.kind === 'str' ? isSafeHttpUrl(props.url.value) : null;
      if (safe) props.url = { kind: 'str', value: safe };
      else delete props.url;
    }

    // 收集 action 内静态 openPost 引用
    const recordActionCitations = (act: JsxActionAst) => {
      if (act.kind === 'openPost') this.citations.set(act.slug, act.title);
      else if (act.kind === 'batch') act.actions.forEach(recordActionCitations);
    };
    if (props.onClick?.kind === 'action') recordActionCitations(props.onClick.action);
    if (props.onChange?.kind === 'action') recordActionCitations(props.onChange.action);

    this.nodeCount += 1;
    const children: JsxNodeAst[] = [];
    if (!selfClosing && !VOID_TAGS.has(tag)) {
      let sawCloseTag = false;
      while (this.pos < this.src.length) {
        if (this.src.startsWith(`</${tag}`, this.pos)) {
          const endGt = this.src.indexOf('>', this.pos + 2 + tag.length);
          if (endGt !== -1) {
            this.pos = endGt + 1;
            sawCloseTag = true;
          } else if (this.allowPartial) {
            this.pos = this.src.length;
            this.usedPartialRepair = true;
          } else {
            return null;
          }
          break;
        }
        if (this.src.startsWith('</', this.pos)) {
          if (this.allowPartial) {
            this.usedPartialRepair = true;
            break;
          }
          return null;
        }
        if (this.src[this.pos] === '<') {
          const child = this.parseElement(depth + 1);
          if (child) {
            children.push(child);
            continue;
          }
          if (this.allowPartial && this.usedPartialRepair) {
            break;
          }
          // 若是 <Cite slug="unverified" /> 被 fail-closed 跳过（已推进至标签闭合），仅跳过 Cite
          if (this.skippedInvalidCite) {
            this.skippedInvalidCite = false;
            continue;
          }
          return null;
        }
        if (this.src[this.pos] === '{') {
          const closeIdx = findMatchingBrace(this.src, this.pos);
          if (closeIdx === -1) {
            if (this.allowPartial) {
              this.usedPartialRepair = true;
              break;
            }
            return null;
          }
          const inner = this.src.slice(this.pos + 1, closeIdx).trim();
          this.pos = closeIdx + 1;
          const condNode = this.parseBraceChild(inner, depth + 1);
          if (condNode) children.push(condNode);
          else if (!this.allowPartial) return null;
          continue;
        }
        const nextSpecial = this.findNextSpecial(this.pos);
        const rawText = this.src.slice(this.pos, nextSpecial);
        this.pos = nextSpecial;
        const normalized = normalizeInlineLatexArrows(rawText.replace(/\s+/g, ' '));
        if (normalized.trim() && !UNSAFE_HTML_RE.test(normalized)) {
          children.push({ kind: 'text', value: clampString(normalized.trim()) });
        }
      }
      if (!sawCloseTag) {
        if (this.allowPartial) {
          this.usedPartialRepair = true;
        } else {
          return null;
        }
      }
    } else if (!selfClosing && VOID_TAGS.has(tag)) {
      // 允许空闭合标签如 <Cite slug="x"></Cite>
      this.skipWs();
      if (this.src.startsWith(`</${tag}`, this.pos)) {
        const endGt = this.src.indexOf('>', this.pos + 2 + tag.length);
        if (endGt !== -1) this.pos = endGt + 1;
      }
    }

    return {
      kind: 'elem',
      tag: tag as JsxAllowedTag,
      props,
      children,
    };
  }

  private skipUntilClose(tag: string) {
    const closeTag = `</${tag}>`;
    const idx = this.src.indexOf(closeTag, this.pos);
    this.pos = idx === -1 ? this.src.length : idx + closeTag.length;
  }

  private findNextSpecial(start: number): number {
    let i = start;
    while (i < this.src.length) {
      const ch = this.src[i]!;
      if (ch === '<' || ch === '{') return i;
      i += 1;
    }
    return this.src.length;
  }

  private parseBraceChild(inner: string, depth: number): JsxNodeAst | null {
    if (!inner || depth > this.maxDepth) return null;
    // 1) {cond && <Elem>...</Elem>}
    const andIdx = findTopLevelJsxOperator(inner, '&&');
    if (andIdx !== -1) {
      const condRaw = inner.slice(0, andIdx).trim();
      const rhsRaw = inner.slice(andIdx + 2).trim().replace(/^\(([\s\S]*)\)$/, '$1').trim();
      if (rhsRaw.startsWith('<')) {
        const cond = parseSafeExpr(condRaw, this.allowedNames, this.maxDepth);
        if (!cond) return null;
        const sub = new JsxTreeParser(
          rhsRaw,
          this.setterToState,
          this.allowedNames,
          this.citableTitles,
          this.allowPartial,
          this.maxDepth,
          Math.max(1, this.maxNodes - this.nodeCount),
          this.citations,
        );
        const child = sub.parseRoot();
        if (!child) return null;
        this.nodeCount += sub.nodeCount;
        return { kind: 'when', cond, child };
      }
    }
    // 2) {cond ? <A/> : <B/>}
    const tern = findTopLevelTernary(inner);
    if (tern) {
      const trueRaw = tern.truePart.trim().replace(/^\(([\s\S]*)\)$/, '$1').trim();
      const falseRaw = tern.falsePart.trim().replace(/^\(([\s\S]*)\)$/, '$1').trim();
      if (trueRaw.startsWith('<') && falseRaw.startsWith('<')) {
        const cond = parseSafeExpr(tern.condPart, this.allowedNames, this.maxDepth);
        if (!cond) return null;
        const subTrue = new JsxTreeParser(
          trueRaw,
          this.setterToState,
          this.allowedNames,
          this.citableTitles,
          this.allowPartial,
          this.maxDepth,
          Math.max(1, this.maxNodes - this.nodeCount),
          this.citations,
        );
        const whenTrue = subTrue.parseRoot();
        if (!whenTrue) return null;
        this.nodeCount += subTrue.nodeCount;
        const subFalse = new JsxTreeParser(
          falseRaw,
          this.setterToState,
          this.allowedNames,
          this.citableTitles,
          this.allowPartial,
          this.maxDepth,
          Math.max(1, this.maxNodes - this.nodeCount),
          this.citations,
        );
        const whenFalse = subFalse.parseRoot();
        if (!whenFalse) return null;
        this.nodeCount += subFalse.nodeCount;
        return { kind: 'branch', cond, whenTrue, whenFalse };
      }
    }
    // 3) 普通表达式输出 {expr}
    const expr = parseSafeExpr(inner, this.allowedNames, this.maxDepth);
    return expr ? { kind: 'expr', expr } : null;
  }
}

function findTopLevelJsxOperator(src: string, op: string): number {
  let paren = 0;
  let brace = 0;
  let quote: '"' | "'" | '`' | null = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (paren === 0 && brace === 0 && src.startsWith(op, i)) return i;
  }
  return -1;
}

function findTopLevelTernary(src: string): { condPart: string; truePart: string; falsePart: string } | null {
  let paren = 0;
  let brace = 0;
  let quote: '"' | "'" | '`' | null = null;
  let qPos = -1;
  let depthQ = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (paren === 0 && brace === 0) {
      if (ch === '?') {
        if (qPos === -1) qPos = i;
        else depthQ += 1;
      } else if (ch === ':' && qPos !== -1) {
        if (depthQ === 0) {
          return {
            condPart: src.slice(0, qPos),
            truePart: src.slice(qPos + 1, i),
            falsePart: src.slice(i + 1),
          };
        }
        depthQ -= 1;
      }
    }
  }
  return null;
}

export function compileIntelligentJsx(
  source: string,
  options: CompileIntelligentJsxOptions,
): CompileIntelligentJsxResult | null {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const maxStates = options.maxStates ?? DEFAULT_MAX_STATES;
  const maxDerived = options.maxDerived ?? DEFAULT_MAX_DERIVED;
  const allowPartial = options.allowPartial === true;

  const trimmed = source.trim();
  if (!trimmed) return null;
  if (FORBIDDEN_SOURCE_RE.test(trimmed) || UNSAFE_HTML_RE.test(trimmed)) return null;

  const rootStart = findRootJsxStart(trimmed);
  if (rootStart === -1) return null;

  const preamble = trimmed.slice(0, rootStart);
  const jsxSrc = trimmed.slice(rootStart).replace(/\)\s*;?\s*$/, '').trim();
  const parsedPreamble = parsePreamble(preamble, maxStates, maxDerived, maxDepth);
  if (!parsedPreamble) return null;

  const citations = new Map<string, string>();
  const parser = new JsxTreeParser(
    jsxSrc,
    parsedPreamble.setterToState,
    parsedPreamble.allowedNames,
    options.citableTitles,
    allowPartial,
    maxDepth,
    maxNodes,
    citations,
  );
  const root = parser.parseRoot();
  if (!root) return null;

  const program: IntelligentJsxProgram = {
    states: parsedPreamble.states,
    derived: parsedPreamble.derived,
    root,
  };
  if (!isValidIntelligentJsxProgram(program)) return null;

  return {
    program,
    citations: [...citations.entries()].map(([slug, title]) => ({ slug, title })),
    partial: parser.didRepair(),
  };
}

/* =========================================================================
 * 纯有界运行时评估器（Zero eval / new Function）
 * ========================================================================= */

export interface EvalBudget {
  ops: number;
  maxOps: number;
}

export function evaluateJsxExpr(
  expr: JsxExprAst,
  scope: Readonly<Record<string, JsxPrimitiveValue>>,
  budget: EvalBudget = { ops: 0, maxOps: DEFAULT_OP_BUDGET },
): JsxPrimitiveValue | null {
  budget.ops += 1;
  if (budget.ops > budget.maxOps) return null;

  switch (expr.kind) {
    case 'lit':
      return expr.value;
    case 'ident': {
      if (!Object.prototype.hasOwnProperty.call(scope, expr.name)) return null;
      return scope[expr.name] ?? null;
    }
    case 'unary': {
      const arg = evaluateJsxExpr(expr.arg, scope, budget);
      if (arg === null) return null;
      return expr.op === '!' ? !arg : -Number(arg);
    }
    case 'binary': {
      if (expr.op === '&&') {
        const l = evaluateJsxExpr(expr.left, scope, budget);
        if (l === null) return null;
        return l ? evaluateJsxExpr(expr.right, scope, budget) : l;
      }
      if (expr.op === '||') {
        const l = evaluateJsxExpr(expr.left, scope, budget);
        if (l === null) return null;
        return l ? l : evaluateJsxExpr(expr.right, scope, budget);
      }
      const left = evaluateJsxExpr(expr.left, scope, budget);
      const right = evaluateJsxExpr(expr.right, scope, budget);
      if (left === null || right === null) return null;
      switch (expr.op) {
        case '+':
          if (typeof left === 'string' || typeof right === 'string') {
            return clampString(`${String(left)}${String(right)}`);
          }
          return Number(left) + Number(right);
        case '-':
          return Number(left) - Number(right);
        case '*':
          return Number(left) * Number(right);
        case '/': {
          const denom = Number(right);
          return denom === 0 ? 0 : Number(left) / denom;
        }
        case '%': {
          const denom = Number(right);
          return denom === 0 ? 0 : Number(left) % denom;
        }
        case '===':
          return left === right;
        case '!==':
          return left !== right;
        case '<':
          return Number(left) < Number(right);
        case '<=':
          return Number(left) <= Number(right);
        case '>':
          return Number(left) > Number(right);
        case '>=':
          return Number(left) >= Number(right);
      }
      return null;
    }
    case 'ternary': {
      const cond = evaluateJsxExpr(expr.cond, scope, budget);
      if (cond === null) return null;
      return evaluateJsxExpr(cond ? expr.whenTrue : expr.whenFalse, scope, budget);
    }
    case 'template': {
      let out = '';
      for (const part of expr.parts) {
        if (typeof part === 'string') {
          out += part;
        } else {
          const val = evaluateJsxExpr(part, scope, budget);
          out += val === null ? '' : String(val);
        }
        if (out.length >= MAX_STRING_LEN) return out.slice(0, MAX_STRING_LEN);
      }
      return clampString(out);
    }
    case 'call': {
      const vals: number[] = [];
      for (const arg of expr.args) {
        const v = evaluateJsxExpr(arg, scope, budget);
        if (v === null) return null;
        vals.push(Number(v));
      }
      switch (expr.fn) {
        case 'min':
          return vals.length ? Math.min(...vals) : 0;
        case 'max':
          return vals.length ? Math.max(...vals) : 0;
        case 'round':
          return Number.isFinite(vals[0]) ? Math.round(vals[0]!) : 0;
        case 'floor':
          return Number.isFinite(vals[0]) ? Math.floor(vals[0]!) : 0;
        case 'ceil':
          return Number.isFinite(vals[0]) ? Math.ceil(vals[0]!) : 0;
        case 'abs':
          return Number.isFinite(vals[0]) ? Math.abs(vals[0]!) : 0;
        case 'clamp': {
          const [v = 0, lo = 0, hi = 100] = vals;
          return Math.max(lo, Math.min(hi, v));
        }
        case 'fmt': {
          const v = vals[0];
          if (v === undefined || !Number.isFinite(v)) return '0';
          return Math.round(v).toLocaleString('zh-CN');
        }
      }
    }
  }
}

export function evaluateJsxScope(
  program: IntelligentJsxProgram,
  userEdits: Readonly<Record<string, JsxPrimitiveValue>>,
  budget: EvalBudget = { ops: 0, maxOps: DEFAULT_OP_BUDGET },
): Record<string, JsxPrimitiveValue> {
  const scope: Record<string, JsxPrimitiveValue> = {};
  for (const st of program.states) {
    scope[st.name] = Object.prototype.hasOwnProperty.call(userEdits, st.name)
      ? userEdits[st.name]!
      : st.initial;
  }
  for (const d of program.derived) {
    const val = evaluateJsxExpr(d.expr, scope, budget);
    if (val !== null) scope[d.name] = val;
  }
  return scope;
}

export function collectCitationsFromJsxProgram(
  program: IntelligentJsxProgram,
): Array<{ slug: string; title: string }> {
  const seen = new Set<string>();
  const out: Array<{ slug: string; title: string }> = [];
  const push = (slug: string, title: string) => {
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    out.push({ slug, title: title || slug });
  };
  const walkAction = (act: JsxActionAst) => {
    if (act.kind === 'openPost') push(act.slug, act.title);
    else if (act.kind === 'batch') act.actions.forEach(walkAction);
  };
  const walk = (node: JsxNodeAst) => {
    if (node.kind === 'when') {
      walk(node.child);
      return;
    }
    if (node.kind === 'branch') {
      walk(node.whenTrue);
      walk(node.whenFalse);
      return;
    }
    if (node.kind !== 'elem') return;
    if (node.tag === 'Cite' && node.props.slug?.kind === 'str') {
      const title = node.props.title?.kind === 'str' ? node.props.title.value : node.props.slug.value;
      push(node.props.slug.value, title);
    } else if (node.props.slug?.kind === 'str') {
      const title = node.props.titleRef?.kind === 'str' ? node.props.titleRef.value : node.props.slug.value;
      push(node.props.slug.value, title);
    }
    if (node.props.onClick?.kind === 'action') walkAction(node.props.onClick.action);
    if (node.props.onChange?.kind === 'action') walkAction(node.props.onChange.action);
    node.children.forEach(walk);
  };
  walk(program.root);
  return out;
}

/* =========================================================================
 * Anti-Plastic-Card Guard & Markdown 展平
 * ========================================================================= */

const TRUE_JSX_UI_TAGS = new Set<JsxAllowedTag>([
  'Slider',
  'Checkbox',
  'Select',
  'Button',
  'Flow',
  'Node',
  'Metric',
  'Progress',
  'Bar',
  'Copy',
]);

export function isDecorativeProseJsxProgram(program: IntelligentJsxProgram): boolean {
  if (program.states.length > 0) return false;
  let hasSubstantive = false;
  let containerCount = 0;
  let textCount = 0;
  let totalChars = 0;

  const walk = (node: JsxNodeAst) => {
    if (hasSubstantive) return;
    if (node.kind === 'when') {
      walk(node.child);
      return;
    }
    if (node.kind === 'branch') {
      walk(node.whenTrue);
      walk(node.whenFalse);
      return;
    }
    if (node.kind === 'text') {
      textCount += 1;
      totalChars += node.value.length;
      return;
    }
    if (node.kind !== 'elem') return;
    if (TRUE_JSX_UI_TAGS.has(node.tag)) {
      hasSubstantive = true;
      return;
    }
    if (node.tag === 'Box') containerCount += 1;
    node.children.forEach(walk);
  };

  walk(program.root);
  return (
    !hasSubstantive &&
    containerCount >= 1 &&
    textCount >= 1 &&
    (containerCount >= 2 || textCount >= 2 || totalChars >= 40)
  );
}

export function flattenDecorativeJsxToMarkdown(program: IntelligentJsxProgram): string {
  const budget: EvalBudget = { ops: 0, maxOps: DEFAULT_OP_BUDGET };
  const scope = evaluateJsxScope(program, {}, budget);
  const lines: string[] = [];

  const evalInline = (nodes: JsxNodeAst[]): string => {
    const parts: string[] = [];
    for (const child of nodes) {
      if (child.kind === 'text') {
        parts.push(child.value);
      } else if (child.kind === 'expr') {
        const val = evaluateJsxExpr(child.expr, scope, budget);
        if (val !== null) parts.push(String(val));
      } else if (child.kind === 'when') {
        const cond = evaluateJsxExpr(child.cond, scope, budget);
        if (cond) parts.push(evalInline([child.child]));
      } else if (child.kind === 'branch') {
        const cond = evaluateJsxExpr(child.cond, scope, budget);
        if (cond !== null) parts.push(evalInline([cond ? child.whenTrue : child.whenFalse]));
      } else if (child.kind === 'elem' && child.tag !== 'Cite') {
        parts.push(evalInline(child.children));
      }
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  };

  const walk = (node: JsxNodeAst) => {
    if (node.kind === 'text') {
      lines.push(node.value);
      return;
    }
    if (node.kind === 'expr') {
      const val = evaluateJsxExpr(node.expr, scope, budget);
      if (val !== null) {
        const text = String(val).trim();
        if (text) lines.push(text);
      }
      return;
    }
    if (node.kind === 'when') {
      const cond = evaluateJsxExpr(node.cond, scope, budget);
      if (cond) walk(node.child);
      return;
    }
    if (node.kind === 'branch') {
      const cond = evaluateJsxExpr(node.cond, scope, budget);
      if (cond === null) return;
      walk(cond ? node.whenTrue : node.whenFalse);
      return;
    }
    if (node.kind !== 'elem') return;
    if (node.tag === 'Heading') {
      const text = evalInline(node.children);
      if (text) lines.push(`### ${text}`);
      return;
    }
    if (node.tag === 'Text') {
      const text = evalInline(node.children);
      if (text) lines.push(text);
      return;
    }
    if (node.tag === 'Cite') return;
    if (node.tag === 'Box') {
      const titleProp = node.props.title?.kind === 'str' ? node.props.title.value : '';
      if (titleProp) lines.push(`- **${titleProp}**`);
    }
    node.children.forEach(walk);
  };
  walk(program.root);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* =========================================================================
 * 递归 Wire / Storage 校验（fail-closed，防止损坏或篡改的 v2 AST 进入运行时）
 * ========================================================================= */

function isValidExpr(raw: unknown, depth = 0): raw is JsxExprAst {
  if (depth > MAX_EXPR_DEPTH || !isRecord(raw) || typeof raw.kind !== 'string') return false;
  switch (raw.kind) {
    case 'lit':
      return typeof raw.value === 'string' || typeof raw.value === 'number' || typeof raw.value === 'boolean';
    case 'ident':
      return typeof raw.name === 'string' && isIdentSafe(raw.name);
    case 'unary':
      return (raw.op === '!' || raw.op === '-') && isValidExpr(raw.arg, depth + 1);
    case 'binary':
      return (
        typeof raw.op === 'string' &&
        ALLOWED_BINARY_OPS.has(raw.op) &&
        isValidExpr(raw.left, depth + 1) &&
        isValidExpr(raw.right, depth + 1)
      );
    case 'ternary':
      return (
        isValidExpr(raw.cond, depth + 1) &&
        isValidExpr(raw.whenTrue, depth + 1) &&
        isValidExpr(raw.whenFalse, depth + 1)
      );
    case 'template':
      return (
        Array.isArray(raw.parts) &&
        raw.parts.length <= 40 &&
        raw.parts.every((p) => typeof p === 'string' || isValidExpr(p, depth + 1))
      );
    case 'call':
      return (
        typeof raw.fn === 'string' &&
        ALLOWED_HELPERS.has(raw.fn) &&
        Array.isArray(raw.args) &&
        raw.args.length <= 4 &&
        raw.args.every((a) => isValidExpr(a, depth + 1))
      );
    default:
      return false;
  }
}

function isValidAction(raw: unknown, depth = 0): raw is JsxActionAst {
  if (depth > 6 || !isRecord(raw) || typeof raw.kind !== 'string') return false;
  switch (raw.kind) {
    case 'set':
      return typeof raw.stateKey === 'string' && isIdentSafe(raw.stateKey) && isValidExpr(raw.value);
    case 'setFromEvent':
      return typeof raw.stateKey === 'string' && isIdentSafe(raw.stateKey);
    case 'batch':
      return (
        Array.isArray(raw.actions) &&
        raw.actions.length <= MAX_ACTION_BATCH &&
        raw.actions.every((a) => isValidAction(a, depth + 1))
      );
    case 'ask':
      return isValidExpr(raw.prompt);
    case 'copy':
      return isValidExpr(raw.text);
    case 'openPost':
      return typeof raw.slug === 'string' && typeof raw.title === 'string';
    case 'openUrl':
      return typeof raw.url === 'string' && Boolean(isSafeHttpUrl(raw.url));
    default:
      return false;
  }
}

function isValidProp(raw: unknown): raw is JsxPropValue {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return false;
  if (raw.kind === 'bool') return raw.value === true;
  if (raw.kind === 'str') return typeof raw.value === 'string';
  if (raw.kind === 'expr') return isValidExpr(raw.expr);
  if (raw.kind === 'action') return isValidAction(raw.action);
  return false;
}

function isValidNode(raw: unknown, depth = 0): raw is JsxNodeAst {
  if (depth > 12 || !isRecord(raw) || typeof raw.kind !== 'string') return false;
  switch (raw.kind) {
    case 'text':
      return typeof raw.value === 'string';
    case 'expr':
      return isValidExpr(raw.expr);
    case 'when':
      return isValidExpr(raw.cond) && isValidNode(raw.child, depth + 1);
    case 'branch':
      return (
        isValidExpr(raw.cond) &&
        isValidNode(raw.whenTrue, depth + 1) &&
        isValidNode(raw.whenFalse, depth + 1)
      );
    case 'elem':
      return (
        typeof raw.tag === 'string' &&
        ALLOWED_TAG_SET.has(raw.tag) &&
        isRecord(raw.props) &&
        Object.values(raw.props).every(isValidProp) &&
        Array.isArray(raw.children) &&
        raw.children.length <= DEFAULT_MAX_NODES &&
        raw.children.every((c) => isValidNode(c, depth + 1))
      );
    default:
      return false;
  }
}

export function isValidIntelligentJsxProgram(raw: unknown): raw is IntelligentJsxProgram {
  if (!isRecord(raw)) return false;
  if (!Array.isArray(raw.states) || raw.states.length > DEFAULT_MAX_STATES) return false;
  if (!Array.isArray(raw.derived) || raw.derived.length > DEFAULT_MAX_DERIVED) return false;
  const statesOk = raw.states.every(
    (s) =>
      isRecord(s) &&
      typeof s.name === 'string' &&
      isIdentSafe(s.name) &&
      typeof s.setter === 'string' &&
      isIdentSafe(s.setter) &&
      (typeof s.initial === 'string' || typeof s.initial === 'number' || typeof s.initial === 'boolean'),
  );
  const derivedOk = raw.derived.every(
    (d) => isRecord(d) && typeof d.name === 'string' && isIdentSafe(d.name) && isValidExpr(d.expr),
  );
  return statesOk && derivedOk && isValidNode(raw.root);
}
