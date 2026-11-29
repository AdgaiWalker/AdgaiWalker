import {
  DEFAULT_QUICK_REPLIES,
  ruleNextStep,
} from '@walker/shared';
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
  /** 流式生成中的增量原文，结束后切为正式步骤排版 */
  streamingText?: string;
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
      .map((turn) => ({ ...turn, restored: true }));
  } catch {
    return [];
  }
}

export function saveStoredTurns(turns: IntakeChatTurn[]): void {
  if (typeof window === 'undefined') return;
  try {
    const completed = turns
      .filter((turn) => Boolean(turn.answer))
      .map(({ restored: _restored, streamed: _streamed, streamingText: _streamingText, ...rest }) => rest);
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

/** 构造本地无阻塞规则拆解兜底及站内初始检索结果。 */
export function buildLocalIntakeFallback(
  raw: string,
  errorCode: string | null | undefined,
): {
  answer: IntakeResult;
  relatedPosts: IntakeRelatedPost[];
  degradedNotice: string | null;
} {
  const local = ruleNextStep(raw);
  const answer: IntakeResult = {
    clueId: 'local-fallback',
    nextStep: local.nextStep,
    bucketId: local.bucketId,
    aiUsedFlag: false,
    poolStatus: 'local',
    quickReplies: DEFAULT_QUICK_REPLIES[local.bucketId] ?? DEFAULT_QUICK_REPLIES.default,
  };
  const relatedPosts: IntakeRelatedPost[] = searchContentItems(getAllItems(), raw, 3)
    .map((hit) => ({ title: hit.title, url: hit.url }));
  const degradedNotice =
    errorCode === 'guest-quota-exceeded'
      ? '免费 AI 次数已用完，已切换为本地拆解'
      : errorCode === 'rate-limited'
        ? '提问较频繁，先提供本地拆解'
        : null;
  return { answer, relatedPosts, degradedNotice };
}
