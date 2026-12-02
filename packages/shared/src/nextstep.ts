/**
 * 线索输入门槛与 nextStep 五桶 + default / AI 校验合同。
 */
import { coerceJsonRecord, sanitizePlainText } from './assistant.js';
import { isOneOf } from './guards.js';

export type ClueSource = 'manual-self' | 'tools-visitor' | 'wechat' | 'live' | 'other-external';
export type CluePoolStatus = 'candidate' | 'in-pool' | 'discarded';

export const CLUE_BODY_MIN_LENGTH = 1;
export const CLUE_QUOTA_MIN_LENGTH = 4;

export function consumesGuestQuota(body: string): boolean {
  return body.trim().length >= CLUE_QUOTA_MIN_LENGTH;
}

export const CLUE_SOURCES: readonly ClueSource[] = [
  'manual-self', 'tools-visitor', 'wechat', 'live', 'other-external',
] as const;

export const isClueSource = isOneOf(CLUE_SOURCES);

export function isValidClueBody(body: string): boolean {
  return body.trim().length >= CLUE_BODY_MIN_LENGTH;
}

export function assertClueBody(body: string): void {
  if (!isValidClueBody(body)) throw new Error('validation-error:clue-body-too-short');
}

export type SourceBucket = 'visitor' | 'self' | 'external';

const NEXT_STEP_BUCKET_IDS = ['learn-ai', 'writing', 'coding', 'form', 'productivity', 'default'] as const;
export type NextStepBucketId = (typeof NEXT_STEP_BUCKET_IDS)[number];

export interface NextStepBucket {
  id: NextStepBucketId;
  label: string;
  triggers: string[];
  nextStep: string;
}

const BUCKETS: NextStepBucket[] = [
  { id: 'learn-ai', label: '学 AI 入门', triggers: ['学 ai', '学ai', '入门', '从哪开始', '不会用'], nextStep: '先选一个最小场景（比如写一段周报提纲），用同一工具连续做 3 次，记下每次卡在哪一步。' },
  { id: 'writing', label: '写作与表达', triggers: ['公众号', '文章', '写作', '文案', '周报'], nextStep: '用一句话说清读者是谁、读完要能做什么；先写 5 条大纲再扩一段正文。' },
  { id: 'coding', label: '代码与排查', triggers: ['代码', '项目', '接口', 'bug', '改页面'], nextStep: '复现问题并写清期望/实际；先改最小可验证路径，跑通再扩范围。' },
  { id: 'form', label: '表单与收集', triggers: ['报名', '表单', '收集', '问卷'], nextStep: '列出必填字段 ≤5 个与提交后去向；先做一版纸面字段表再落工具。' },
  { id: 'productivity', label: '效率与重复劳动', triggers: ['效率', '提效', '重复', '加班'], nextStep: '挑本周最重复的一件事，记耗时与触发条件，先自动化或模板化其中一步。' },
  { id: 'default', label: '通用起步', triggers: [], nextStep: '用一句完整场景描述：谁、在什么情况下、想达成什么、现在卡在哪（至少 10 个字）。' },
];

export function matchedNextStepTrigger(body: string): { bucketId: NextStepBucketId; trigger: string } | null {
  const lower = body.toLowerCase();
  for (const bucket of BUCKETS) {
    if (bucket.id === 'default') continue;
    const trigger = bucket.triggers.find((t) => lower.includes(t));
    if (trigger) return { bucketId: bucket.id, trigger };
  }
  return null;
}

export function matchNextStepBucket(body: string): NextStepBucketId {
  return matchedNextStepTrigger(body)?.bucketId ?? 'default';
}

export function ruleNextStep(body: string): { bucketId: NextStepBucketId; nextStep: string } {
  const bucketId = matchNextStepBucket(body);
  const bucket = BUCKETS.find((b) => b.id === bucketId) ?? BUCKETS[BUCKETS.length - 1]!;
  return { bucketId, nextStep: bucket.nextStep };
}

export function nextStepBucketLabel(id: NextStepBucketId): string {
  return (BUCKETS.find((b) => b.id === id) ?? BUCKETS[BUCKETS.length - 1]!).label;
}

export const isNextStepBucketId = isOneOf(NEXT_STEP_BUCKET_IDS);

export function sanitizeNextStepText(raw: string): string {
  return sanitizePlainText(raw, true);
}

export const AI_NEXT_STEP_MAX_LENGTH = 200;

export interface AiNextStepOutput {
  bucketId: NextStepBucketId;
  nextStep: string;
  suggestedSlug: string | null;
  quickReplies?: string[];
}

export const DEFAULT_QUICK_REPLIES: Record<NextStepBucketId, string[]> = {
  'learn-ai': ['海外支付卡在哪了？', '提示词总写不符合预期', '想把 AI 接进已有流程'],
  writing: ['开头卡住写不出来', '结构太散怎么梳理', '篇幅太长怎么精炼'],
  coding: ['依赖和环境报错卡住了', '不知该选什么技术方案', '逻辑跑不通想查问题'],
  productivity: ['工具太多不知道怎么选', '流程太繁琐想做自动化', '怎么让新习惯持续执行'],
  form: ['需求想不清楚怎么提', '怎么做最小可行 MVP 砍范围', '不知道第一步该先做什么'],
  default: ['具体第一步我该怎么做？', '有没有更省成本的捷径？', '遇到困难还能怎么解决？'],
};

export function parseAiNextStepOutput(raw: unknown, citableSlugs: ReadonlySet<string>): AiNextStepOutput | null {
  const obj = coerceJsonRecord(raw);
  if (!obj || !isNextStepBucketId(obj.bucketId) || typeof obj.nextStep !== 'string') return null;
  if (/<svg\b|<\/svg>|<path\b|viewbox=|```(?:svg|xml|html|tsx|jsx|javascript|python|bash)?/i.test(obj.nextStep)) {
    return null;
  }
  const nextStep = sanitizeNextStepText(obj.nextStep);
  if (nextStep.length < 4 || nextStep.length > AI_NEXT_STEP_MAX_LENGTH) return null;
  const suggestedSlug =
    typeof obj.suggestedSlug === 'string' && citableSlugs.has(obj.suggestedSlug) ? obj.suggestedSlug : null;
  let quickReplies = Array.isArray(obj.quickReplies)
    ? obj.quickReplies
        .filter((item): item is string => typeof item === 'string')
        .map(sanitizeNextStepText)
        .filter((item) => item.length >= 2 && item.length <= 18)
        .slice(0, 3)
    : [];
  if (quickReplies.length === 0) {
    quickReplies = DEFAULT_QUICK_REPLIES[obj.bucketId] ?? DEFAULT_QUICK_REPLIES.default;
  }
  return { bucketId: obj.bucketId, nextStep, suggestedSlug, quickReplies };
}
