import { placementContentAvailable } from '@walker/shared/assistant';
import type { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import type { ConversationTurnView } from '@walker/shared/assistant';
import { sha256Hex } from '../common/crypto';

/** 全站每日 AI 请求预算默认上限（env ASSISTANT_DAILY_LIMIT 可调） */
export const ASSISTANT_DAILY_LIMIT_DEFAULT = 200;

export const DEFAULT_WIKI_ASSISTANT = {
  key: 'default-wiki-assistant',
  agentRevisionId: 'default-wiki-assistant',
  name: '站内助手',
  revision: 1,
  isDefault: true,
} as const;

export const REQUEST_KEY_RE = /^[a-zA-Z0-9_-]{8,128}$/;
export const SCOPE_SLUG_RE = /^[a-zA-Z0-9_/-]{1,200}$/;
export const MESSAGE_ID_RE = /^message-[a-f0-9]{24}$/;

export function normalizePlacementScope(input: {
  placementKey?: string | null;
  scopeSlug?: string | null;
}): { placementKey: string; scopeSlug: string } {
  return {
    placementKey: input.placementKey?.trim() ?? '',
    scopeSlug: input.scopeSlug?.trim() ?? '',
  };
}

export function buildAskCompositeKey(
  anonHash: string,
  requestIdentity: string,
  input: {
    placementKey?: string | null;
    scopeSlug?: string | null;
    memberKey?: string | null;
    deploymentGeneration?: number | null;
  },
): string {
  const { placementKey, scopeSlug } = normalizePlacementScope(input);
  return `${anonHash}\n${requestIdentity}\n${placementKey}\n${scopeSlug}\n${input.memberKey ?? ''}\n${input.deploymentGeneration ?? ''}`;
}

export function conversationIdFor(anonHash: string, placementKey: string, scopeSlug: string): string {
  return stableAssistantId(anonHash, `${placementKey}\n${scopeSlug}`, 'conversation');
}

export function findAssistantTurnMessage(
  turns: readonly ConversationTurnView[],
  messageId: string,
) {
  for (const turn of turns) {
    const message = turn.messages.find((item) => item.id === messageId && item.role === 'assistant');
    if (message) return { turn, message };
  }
  return null;
}

export async function loadAvailableSnapshot(
  content: Pick<FsSiteContentIndex, 'loadCitableSnapshot'>,
  placementKey: string,
  scopeSlug: string,
) {
  const snapshot = await content.loadCitableSnapshot().catch(() => null);
  if (!snapshot || !placementContentAvailable(placementKey, scopeSlug, snapshot.entries.map((entry) => entry.slug))) {
    return null;
  }
  return snapshot;
}

/** 从环境变量解析每日 AI 请求预算上限，无效或非正数时回退默认值。 */
export function resolveAssistantDailyLimit(): number {
  const configured = Number(process.env.ASSISTANT_DAILY_LIMIT);
  return Number.isFinite(configured) && configured > 0 ? configured : ASSISTANT_DAILY_LIMIT_DEFAULT;
}

/** 站点时区（UTC+8）的当日日期串（YYYY-MM-DD）。 */
export function todayCN(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 根据匿名哈希、键和实体类别生成确定性短 ID。 */
export function stableAssistantId(anonHash: string, key: string, kind: string): string {
  return `${kind}-${sha256Hex(`${anonHash}\n${key}\n${kind}`).slice(0, 24)}`;
}

/**
 * 在给定时间预算内等待异步任务完成；超时返回 fallback。
 * `swallowErrors` 为 true 时同步吞掉任务异常并返回 fallback。
 */
export async function raceWithBudget<T>(
  work: Promise<T>,
  budgetMs: number,
  fallback: T,
  swallowErrors: boolean,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), budgetMs);
    timer.unref?.();
  });
  try {
    const guarded = swallowErrors ? work.catch(() => fallback) : work;
    return await Promise.race([guarded, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 每日 AI 请求预算追踪器：优先使用持久计数，存储超时或失败时 fail-open 退回按日进程内计数。
 */
export class DailyBudgetTracker {
  private fallbackDate = '';
  private fallbackCount = 0;

  constructor(private readonly dailyLimit: number) {}

  async consume(
    dateKey: string,
    bumpStored: () => Promise<number | null>,
  ): Promise<{ exceeded: boolean; storageFailed: boolean }> {
    const storedUsed = await bumpStored();
    let used = storedUsed ?? 0;
    const storageFailed = storedUsed === null;
    if (storageFailed) {
      if (this.fallbackDate !== dateKey) {
        this.fallbackDate = dateKey;
        this.fallbackCount = 0;
      }
      this.fallbackCount += 1;
      used = this.fallbackCount;
    }
    return { exceeded: used > this.dailyLimit, storageFailed };
  }
}
