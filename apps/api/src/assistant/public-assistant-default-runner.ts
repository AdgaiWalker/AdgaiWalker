import {
  supportsDefaultPublicRunner,
  type AssistantRunResult,
} from '@walker/shared';
import type { AssistantRunnerPort } from '../ports/assistant-runner.port';

export const DEFAULT_WIKI_ASSISTANT = {
  key: 'default-wiki-assistant',
  agentRevisionId: 'default-wiki-assistant',
  name: '站内助手',
  revision: 1,
  isDefault: true,
} as const;

export interface PublicDeploymentHistoryAccess {
  generation: number | null;
  revisions: Map<string, { name: string; revision: number }>;
}

/** 执行免 Deployment 的文章页与全站检索默认助手调用（聚焦当前文章、确保降级不双发 delta、过滤可引用 slug）。 */
export async function invokeDefaultPostAssistant(options: {
  runner: AssistantRunnerPort;
  sessionId: string | null;
  scopeSlug: string;
  entries: ReadonlyArray<{ slug: string; title: string }>;
  citableSlugs: ReadonlySet<string>;
  redactedText: string;
  visitorKey: string;
  signal?: AbortSignal;
  emitDelta: (delta: string) => void;
}): Promise<{ result: AssistantRunResult; emittedDelta: boolean; startedAt: number }> {
  const { runner, sessionId, scopeSlug, entries, citableSlugs, redactedText, visitorKey, signal, emitDelta } = options;
  const currentEntry = entries.find((item) => item.slug === scopeSlug);
  const text =
    sessionId || scopeSlug === 'site-public'
      ? redactedText
      : `当前文章：${currentEntry ? `${currentEntry.title}（${currentEntry.slug}）` : scopeSlug}\n访客问题：${redactedText}`;
  const runnerInput = { sessionId, text, visitorKey, ...(signal ? { signal } : {}) };
  const startedAt = Date.now();
  let emittedDelta = false;
  const raw = runner.askStream
    ? await runner.askStream(runnerInput, (delta) => {
      if (!delta) return;
      emittedDelta = true;
      emitDelta(delta);
    })
    : await runner.ask(runnerInput);
  const seen = new Set<string>();
  const citations = raw.citations.filter((c) => citableSlugs.has(c.slug) && !seen.has(c.slug) && (seen.add(c.slug), true));
  return {
    emittedDelta,
    startedAt,
    result: { ...raw, citations, elapsedMs: raw.elapsedMs || Date.now() - startedAt },
  };
}

/** 构造包含默认站内助手的成员访问适配器（仅在支持默认运行器的公开位置注入）。 */
export function withDefaultHistoryMember<
  T extends { publicHistoryMembers(placementKey: string, scopeSlug: string): Promise<PublicDeploymentHistoryAccess> },
>(
  deployments: T,
  defaultMember?: { agentRevisionId: string; name: string; revision: number } | null,
): T {
  if (!defaultMember) return deployments;
  return {
    ...deployments,
    publicHistoryMembers: async (placementKey: string, scopeSlug: string) => {
      const access = await deployments.publicHistoryMembers(placementKey, scopeSlug);
      if (!supportsDefaultPublicRunner(placementKey)) return access;
      const revisions = new Map(access.revisions);
      if (!revisions.has(defaultMember.agentRevisionId)) {
        revisions.set(defaultMember.agentRevisionId, {
          name: defaultMember.name,
          revision: defaultMember.revision,
        });
      }
      return { ...access, revisions };
    },
  };
}
