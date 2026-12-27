/** 访客助手首轮上下文的**唯一打包规则**（服务端与测试共用）。 */

/** 参与打包的条目：只要四个字段，不与任何存储实现耦合。 */
export interface GroundedEntry {
  slug: string;
  title: string;
  tags: readonly string[];
  summary: string;
  body: string;
}

export interface FirstTurnContext {
  /** 全站目录（每条一行），永远完整。 */
  index: string;
  /** 相关正文段落；没有相关条目时为空字符串。 */
  bodies: string;
  /** 实际附带正文的 slug（按相关度排序）——日志与测试据此核对。 */
  includedSlugs: string[];
  /** 相关但被条数/预算挡在外的 slug——如实记录，不假装全给了。 */
  omittedSlugs: string[];
}

export interface PackFirstTurnContextOptions {
  /** 附带的正文条数上限 */
  maxBodies?: number;
  /** 附带正文的总字符预算 */
  bodyBudget?: number;
  /** 命中阈值：低于它的条目视为「不相关」，不附正文（目录里仍然有） */
  minScore?: number; // 默认 2 = 标题/标签/slug 命中一次，或摘要/正文命中两次
  /** 当前聚焦的文章 slug：若存在且在可用条目内，始终优先附带正文 */
  focusSlug?: string | null;
}

const FIRST_TURN_MAX_BODIES = 6;
const FIRST_TURN_BODY_BUDGET_CHARS = 12_000;
const FIRST_TURN_MIN_SCORE = 2;
const TRUNCATED_SUFFIX = '\n…（正文节选）';

/** 把问题切成可比较的词元：拉丁/数字词整词 + 汉字二元组。 */
function questionTerms(question: string): string[] {
  const terms = new Set<string>();
  for (const word of question.match(/[A-Za-z0-9]+/g) ?? []) {
    if (word.length > 1) terms.add(word.toLowerCase());
  }
  for (const run of question.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i += 1) terms.add(run.slice(i, i + 2));
  }
  return [...terms];
}

/** 相关度打分：标题/标签/slug 命中记 2 分，摘要或正文命中记 1 分（每个词只记最高档一次）。 */
function entryRelevance(entry: GroundedEntry, terms: readonly string[]): number {
  const strong = `${entry.slug} ${entry.title} ${entry.tags.join(' ')}`.toLowerCase();
  const weak = entry.summary.toLowerCase();
  const body = entry.body.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (strong.includes(term)) score += 2;
    else if (weak.includes(term)) score += 1;
    else if (body.includes(term)) score += 1;
  }
  return score;
}

function indexLine(entry: GroundedEntry, hasBody: boolean): string {
  const tags = entry.tags.length ? `｜标签: ${entry.tags.join(' ')}` : '';
  return `- slug: ${entry.slug}｜标题: ${entry.title}${tags}｜摘要: ${entry.summary}${hasBody ? '｜正文见下' : ''}`;
}

function entryCost(entry: GroundedEntry): number {
  return entry.body.length + entry.title.length + entry.slug.length + 24;
}

function clampEntryBody(entry: GroundedEntry, budget: number): GroundedEntry {
  if (entryCost(entry) <= budget) return entry;
  const overhead = entry.title.length + entry.slug.length + 24 + TRUNCATED_SUFFIX.length;
  const available = Math.max(0, budget - overhead);
  return {
    ...entry,
    body: available > 0 ? `${entry.body.slice(0, available)}${TRUNCATED_SUFFIX}` : '',
  };
}

export function packFirstTurnContext(
  entries: readonly GroundedEntry[],
  question: string,
  options: PackFirstTurnContextOptions = {},
): FirstTurnContext {
  const maxBodies = options.maxBodies ?? FIRST_TURN_MAX_BODIES;
  const bodyBudget = options.bodyBudget ?? FIRST_TURN_BODY_BUDGET_CHARS;
  const minScore = options.minScore ?? FIRST_TURN_MIN_SCORE;
  const focusSlug = options.focusSlug?.trim() || null;

  const terms = questionTerms(question);
  // 稳定排序：同分保持原顺序（等于快照顺序），不引入随机性。
  const ranked = entries
    .map((entry, order) => ({ entry, order, score: entryRelevance(entry, terms) }))
    .sort((a, b) => (b.score - a.score) || (a.order - b.order));

  const included: GroundedEntry[] = [];
  const omitted: string[] = [];
  const includedSet = new Set<string>();
  let used = 0;

  if (focusSlug && maxBodies > 0) {
    const focused = entries.find((entry) => entry.slug === focusSlug);
    if (focused) {
      const packed = clampEntryBody(focused, bodyBudget);
      included.push(packed);
      includedSet.add(packed.slug);
      used += entryCost(packed);
    }
  }

  for (const { entry, score } of ranked) {
    if (includedSet.has(entry.slug)) continue;
    if (score < minScore) break;
    if (included.length >= maxBodies) { omitted.push(entry.slug); continue; }
    const cost = entryCost(entry);
    if (used + cost > bodyBudget) {
      if (included.length === 0) {
        const packed = clampEntryBody(entry, bodyBudget);
        included.push(packed);
        includedSet.add(packed.slug);
        used += entryCost(packed);
      } else {
        omitted.push(entry.slug);
      }
      continue;
    }
    included.push(entry);
    includedSet.add(entry.slug);
    used += cost;
  }

  const index = entries.map((entry) => indexLine(entry, includedSet.has(entry.slug))).join('\n');
  const bodies = included
    .map((entry) => `- slug: ${entry.slug}｜标题: ${entry.title}\n${entry.body}`)
    .join('\n\n');

  return { index, bodies, includedSlugs: included.map((entry) => entry.slug), omittedSlugs: omitted };
}
