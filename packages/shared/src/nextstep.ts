/**
 * 线索输入门槛与 nextStep 五桶 + default / AI 校验合同。
 */
import { coerceJsonRecord, sanitizePlainText, type AssistantCitation } from './assistant.js';
import { isOneOf } from './guards.js';

export type ClueSource = 'manual-self' | 'tools-visitor' | 'wechat' | 'live' | 'other-external';
export type CluePoolStatus = 'candidate' | 'in-pool' | 'discarded';

export const CLUE_BODY_MIN_LENGTH = 1;
export const CLUE_BODY_MAX_LENGTH = 400;
export const CLUE_QUOTA_MIN_LENGTH = 4;

export function consumesGuestQuota(
  body: string,
  options?: { sessionId?: string; historyLength?: number },
): boolean {
  if (options?.sessionId?.trim()) return true;
  if ((options?.historyLength ?? 0) > 0) return true;
  return body.trim().length >= CLUE_QUOTA_MIN_LENGTH;
}

const CLUE_SOURCES: readonly ClueSource[] = [
  'manual-self', 'tools-visitor', 'wechat', 'live', 'other-external',
] as const;

export const isClueSource = isOneOf(CLUE_SOURCES);

export function isValidClueBody(body: string): boolean {
  const len = body.trim().length;
  return len >= CLUE_BODY_MIN_LENGTH && len <= CLUE_BODY_MAX_LENGTH;
}

export function assertClueBody(body: string): void {
  const len = body.trim().length;
  if (len < CLUE_BODY_MIN_LENGTH) throw new Error('validation-error:clue-body-too-short');
  if (len > CLUE_BODY_MAX_LENGTH) throw new Error('validation-error:clue-body-too-long');
}

const NEXT_STEP_BUCKET_IDS = ['learn-ai', 'writing', 'coding', 'form', 'productivity', 'default'] as const;
export type NextStepBucketId = (typeof NEXT_STEP_BUCKET_IDS)[number];

interface NextStepBucket {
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
  { id: 'default', label: '通用起步', triggers: [], nextStep: '可以告诉我你想了解 Dora 的哪块实践，或者你正在做的一件事和卡住的地方，我帮你翻找站内笔记并拆出下一步。' },
];

const GREETING_RE = /^(?:你好|您好|嗨|哈喽|早安?|晚安|在吗|你是谁|介绍一下|hi|hello|hey)[\s!！?？。.~～]*$/i;
const GREETING_NEXT_STEP =
  '你好！我是 Walker 站内助手，可以帮你翻找 Dora 在这里写过的 AI 实践、生产力装备和产品笔记。直接告诉我你想了解什么，或者点下面任意一个问题开始。';

function matchedNextStepTrigger(body: string): { bucketId: NextStepBucketId; trigger: string } | null {
  const lower = body.toLowerCase();
  for (const bucket of BUCKETS) {
    if (bucket.id === 'default') continue;
    const trigger = bucket.triggers.find((t) => lower.includes(t));
    if (trigger) return { bucketId: bucket.id, trigger };
  }
  return null;
}

function matchNextStepBucket(body: string): NextStepBucketId {
  return matchedNextStepTrigger(body)?.bucketId ?? 'default';
}

export function ruleNextStep(body: string): { bucketId: NextStepBucketId; nextStep: string } {
  if (GREETING_RE.test(body.trim())) {
    return { bucketId: 'default', nextStep: GREETING_NEXT_STEP };
  }
  const bucketId = matchNextStepBucket(body);
  const bucket = BUCKETS.find((b) => b.id === bucketId) ?? BUCKETS[BUCKETS.length - 1]!;
  return { bucketId, nextStep: bucket.nextStep };
}

const isNextStepBucketId = isOneOf(NEXT_STEP_BUCKET_IDS);

function sanitizeNextStepText(raw: string): string {
  return sanitizePlainText(raw, false);
}

const AI_NEXT_STEP_MAX_LENGTH = 1800;
const AI_MAX_CITATIONS = 3;

export interface AiNextStepOutput {
  bucketId: NextStepBucketId;
  nextStep: string;
  suggestedSlug: string | null;
  citations?: AssistantCitation[];
  quickReplies?: string[];
}

export const DEFAULT_QUICK_REPLIES: Record<NextStepBucketId, string[]> = {
  'learn-ai': ['海外支付卡在哪了？', '提示词总写不符合预期', '想把 AI 接进已有流程'],
  writing: ['开头卡住写不出来', '结构太散怎么梳理', '篇幅太长怎么精炼'],
  coding: ['依赖和环境报错卡住了', '不知该选什么技术方案', '逻辑跑不通想查问题'],
  productivity: ['工具太多不知道怎么选', '流程太繁琐想做自动化', '怎么让新习惯持续执行'],
  form: ['需求想不清楚怎么提', '怎么做最小可行 MVP 砍范围', '不知道第一步该先做什么'],
  default: ['Dora 推荐什么生产力装备？', '怎么低成本用上 AI？', '想学 AI 从哪步开始？'],
};

function extractCitableSlugs(obj: Record<string, unknown>, citableSlugs: ReadonlySet<string>): AssistantCitation[] {
  const seen = new Set<string>();
  const citations: AssistantCitation[] = [];
  const pushSlug = (candidate: unknown) => {
    const slug =
      typeof candidate === 'string'
        ? candidate
        : candidate && typeof candidate === 'object' && typeof (candidate as { slug?: unknown }).slug === 'string'
          ? (candidate as { slug: string }).slug
          : null;
    if (!slug || !citableSlugs.has(slug) || seen.has(slug) || citations.length >= AI_MAX_CITATIONS) return;
    seen.add(slug);
    citations.push({ slug });
  };
  pushSlug(obj.suggestedSlug);
  if (Array.isArray(obj.citations)) {
    for (const item of obj.citations) pushSlug(item);
  }
  return citations;
}

export function parseAiNextStepOutput(raw: unknown, citableSlugs: ReadonlySet<string>): AiNextStepOutput | null {
  const obj = coerceJsonRecord(raw);
  if (!obj) return null;
  const bucketId: NextStepBucketId =
    obj.bucketId === undefined ? 'default' : isNextStepBucketId(obj.bucketId) ? obj.bucketId : (null as never);
  if (!bucketId) return null;
  const textRaw =
    typeof obj.nextStep === 'string'
      ? obj.nextStep
      : typeof obj.answer === 'string'
        ? obj.answer
        : null;
  if (textRaw === null) return null;
  if (/<svg\b|<\/svg>|<path\b|viewbox=|```(?:svg|xml|html|tsx|jsx|javascript|python|bash)?/i.test(textRaw)) {
    return null;
  }
  const nextStep = sanitizeNextStepText(textRaw);
  if (nextStep.length < 4 || nextStep.length > AI_NEXT_STEP_MAX_LENGTH) return null;
  const citations = extractCitableSlugs(obj, citableSlugs);
  const suggestedSlug = citations[0]?.slug ?? null;
  let quickReplies = Array.isArray(obj.quickReplies)
    ? obj.quickReplies
        .filter((item): item is string => typeof item === 'string')
        .map((item) => sanitizePlainText(item, true))
        .filter((item) => item.length >= 2 && item.length <= 22)
        .slice(0, 3)
    : [];
  if (quickReplies.length === 0) {
    quickReplies = DEFAULT_QUICK_REPLIES[bucketId] ?? DEFAULT_QUICK_REPLIES.default;
  }
  return { bucketId, nextStep, suggestedSlug, citations, quickReplies };
}
