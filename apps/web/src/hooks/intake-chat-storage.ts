import {
  DEFAULT_QUICK_REPLIES,
  isValidIntelligentJsxProgram,
  ruleNextStep,
  type IntakeReplySegment,
  type IntakeToolTraceItem,
  type NextStepBucketId,
} from '@walker/shared/assistant';
import type { SiteLocale } from '@walker/shared/i18n';
import type { IntakeResult } from '../api/public-api';
import { getAllItems } from '../content';
import { searchContentItems } from '../shared/search-content';

export type IntakeRelatedPost = {
  title: string;
  url: string;
};

export type IntakeChatTurn = {
  id: string;
  body: string;
  /** 失败转本地兜底时仍给出确定性 answer，绝不留下死胡同 */
  answer: IntakeResult | null;
  error: string | null;
  relatedPosts?: IntakeRelatedPost[];
  degradedNotice?: string | null;
  /** 流式生成中的工具调用状态提示 */
  statusText?: string | null;
  /** 流式工具执行轨迹（Codex 风格实时列表） */
  streamingTrace?: IntakeToolTraceItem[];
  /** 流式生成中的增量原文，结束后切为正式步骤排版 */
  streamingText?: string;
  /** 流式生成中的交错段落（Markdown 与已到达的 Intelligent UI 块） */
  streamingSegments?: IntakeReplySegment[];
  /** 本轮已通过 SSE 流式呈现，落定后跳过重复打字机重播 */
  streamed?: boolean;
  /** 首屏从 sessionStorage 还原，跳过重播逐字动效 */
  restored?: boolean;
};

const STORAGE_CHAT_KEY = 'walker:intake-chat-turns';
const STORAGE_SESSION_KEY = 'walker:intake-chat-session-id';

export function loadStoredTurns(): IntakeChatTurn[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (turn): turn is IntakeChatTurn =>
          Boolean(turn && typeof turn === 'object' && turn.answer),
      )
      .map((turn) => {
        const segs = turn.answer?.segments;
        if (!segs || segs.length === 0) return { ...turn, restored: true };
        const safeSegs = segs.filter((seg) => {
          if (seg.type !== 'ui') return true;
          if (seg.block.version === 2) {
            return isValidIntelligentJsxProgram(seg.block.program);
          }
          return true;
        });
        return {
          ...turn,
          restored: true,
          answer: { ...turn.answer!, segments: safeSegs },
        };
      });
  } catch {
    return [];
  }
}

export function saveStoredTurns(turns: IntakeChatTurn[]): void {
  if (typeof window === 'undefined') return;
  try {
    const completed = turns
      .filter((turn) => Boolean(turn.answer))
      .map(
        ({
          restored: _restored,
          streamed: _streamed,
          streamingText: _streamingText,
          streamingSegments: _streamingSegments,
          streamingTrace: _streamingTrace,
          statusText: _statusText,
          ...rest
        }) => rest,
      );
    if (completed.length === 0) {
      window.sessionStorage.removeItem(STORAGE_CHAT_KEY);
    } else {
      window.sessionStorage.setItem(STORAGE_CHAT_KEY, JSON.stringify(completed));
    }
  } catch {
    /* sessionStorage 不可用时静默跳过 */
  }
}

export function loadStoredSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(STORAGE_SESSION_KEY);
  } catch {
    return null;
  }
}

export function saveStoredSessionId(sessionId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(STORAGE_SESSION_KEY, sessionId);
  } catch {}
}

export function clearStoredIntakeChat(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_CHAT_KEY);
    window.sessionStorage.removeItem(STORAGE_SESSION_KEY);
  } catch {}
}

const EN_FALLBACK_NEXT_STEPS: Record<NextStepBucketId, string> = {
  'learn-ai':
    'Pick one tiny real task (e.g. summarizing a note), run it with the same AI tool 3 times, and note where you get stuck each time.',
  writing:
    'Write one sentence naming who the reader is and what they should take away; sketch 5 outline bullets before drafting a paragraph.',
  coding:
    'Reproduce the bug and write down expected vs. actual behavior; fix the smallest verifiable path first before widening scope.',
  form:
    'List up to 5 required fields and where submissions go; draft a plain-text schema before picking a tool.',
  productivity:
    'Pick your most repetitive task this week, note its trigger and time cost, and automate or template just one step first.',
  default:
    'Tell me which part of Dora’s work you want to explore, or one task you are stuck on, and I will search his notes and suggest a concrete next step.',
};

const EN_GREETING_RE = /^(?:hi|hello|hey|good morning|good evening|who are you|你好|您好|嗨)[\s!！?？。.~～]*$/i;
const EN_GREETING_NEXT_STEP =
  'Hi! I am the Walker site assistant. I can help you look up Dora’s notes on AI workflows, productivity gear, and building products—just ask anything or pick a starter below.';

const EN_FALLBACK_QUICK_REPLIES: Record<NextStepBucketId, string[]> = {
  'learn-ai': ['Which tool fits best?', 'Prompts feel too vague', 'How to fit AI into my routine'],
  writing: ['Stuck on the opening', 'Structure feels scattered', 'How to trim it down'],
  coding: ['Environment error', 'Unsure which approach', 'Logic is not working'],
  productivity: ['Too many tools to pick', 'Workflow feels clunky', 'Hard to keep the habit'],
  form: ['Requirements are fuzzy', 'How to scope an MVP', 'What is step one?'],
  default: ['What gear does Dora recommend?', 'How to use AI at low cost?', 'Where should I start with AI?'],
};

function resolveEnglishBucketFallback(raw: string, matched: NextStepBucketId): NextStepBucketId {
  if (matched !== 'default') return matched;
  const lower = raw.toLowerCase();
  if (/learn ai|start|beginner/.test(lower)) return 'learn-ai';
  if (/write|writing|essay|article|note|draft|outline/.test(lower)) return 'writing';
  if (/bug|code|debug|tool|build|error|app|ui/.test(lower)) return 'coding';
  if (/workflow|repeat|repetitive|automate|automation|productivity/.test(lower)) return 'productivity';
  if (/form|signup|survey|collect/.test(lower)) return 'form';
  return 'default';
}

/** 构造本地无阻塞规则拆解兜底及站内初始检索结果。 */
export function buildLocalIntakeFallback(
  raw: string,
  errorCode: string | null | undefined,
  locale: SiteLocale = 'zh-CN',
): {
  answer: IntakeResult;
  relatedPosts: IntakeRelatedPost[];
  degradedNotice: string | null;
} {
  const local = ruleNextStep(raw);
  const bucketId = locale === 'en' ? resolveEnglishBucketFallback(raw, local.bucketId) : local.bucketId;
  const nextStep =
    locale === 'en'
      ? EN_GREETING_RE.test(raw.trim())
        ? EN_GREETING_NEXT_STEP
        : EN_FALLBACK_NEXT_STEPS[bucketId]
      : local.nextStep;
  const answer: IntakeResult = {
    clueId: 'local-fallback',
    nextStep,
    bucketId,
    aiUsedFlag: false,
    poolStatus: 'local',
    quickReplies:
      locale === 'en'
        ? (EN_FALLBACK_QUICK_REPLIES[bucketId] ?? EN_FALLBACK_QUICK_REPLIES.default)
        : (DEFAULT_QUICK_REPLIES[bucketId] ?? DEFAULT_QUICK_REPLIES.default),
  };
  const relatedPosts: IntakeRelatedPost[] = searchContentItems(getAllItems(), raw, 6)
    .filter((hit) => hit.url.startsWith('/posts/'))
    .slice(0, 3)
    .map((hit) => ({ title: hit.title, url: hit.url }));
  const degradedNotice =
    locale === 'en'
      ? errorCode === 'guest-quota-exceeded'
        ? 'Free AI quota reached — showing local site matches & guidance'
        : errorCode === 'rate-limited'
          ? 'Too many requests — showing local site matches & guidance'
          : 'Site AI is currently unreachable — showing local site matches & guidance'
      : errorCode === 'guest-quota-exceeded'
        ? '免费 AI 次数已用完，以下为站内本地匹配与参考'
        : errorCode === 'rate-limited'
          ? '提问较频繁，以下为站内本地匹配与参考'
          : '当前未连上站内 AI 服务，以下为站内本地检索与通用参考';
  return { answer, relatedPosts, degradedNotice };
}
