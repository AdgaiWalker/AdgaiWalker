import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  findPlacement,
  placementContentAvailable,
  supportsDefaultPublicRunner,
  type AssistantRunResult,
  type DegradeReason,
  type PublicConversationHistory,
  type PublicAssistantStopStatus,
  type PublicPlacementManifest,
} from '@walker/shared';
import { newId } from '../common/ids';
import { ApiError, validationError } from '../common/http-error';
import { hashAnonId } from '../auth/anon-cookie';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import { ASSISTANT_RUNNER, RULE_ASSISTANT, type AssistantRunnerPort } from '../ports/assistant-runner.port';
import { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { AssistantEventRecorder } from './assistant-event-recorder.service';
import { JevFastPathService } from './jev-fast-path.service';
import {
  DailyBudgetTracker,
  MESSAGE_ID_RE,
  raceWithBudget,
  resolveAssistantDailyLimit,
  stableAssistantId,
  todayCN,
} from './assistant-common';
import {
  createAnswerDelivery,
  deliverDuplicateAnswer,
  deliverStoppedAnswer,
  emitAcceptedFrame,
  replayStreamFrames,
  type AnswerDelivery,
  type ConversationContext,
  type PublicAssistantAskInput,
  type PublicAssistantAskResult,
  type PublicAssistantGate,
  type PublicAssistantStreamSink,
} from './public-assistant-stream';
import { finishPublicAssistantRun } from './public-assistant-completion';
import {
  attachConversationAttempt,
  ensureVisitorConversation,
  loadVisitorConversationHistory,
  resolveLogicalConversationId,
  stopVisitorMessage,
} from './public-assistant-conversation';
import {
  DEFAULT_WIKI_ASSISTANT,
  invokeDefaultPostAssistant,
  type PublicDeploymentHistoryAccess,
} from './public-assistant-default-runner';
import {
  preflightVisitorAsk,
  recordVisitorInteraction,
} from './public-assistant-interaction';

export {
  DEFAULT_WIKI_ASSISTANT,
  type PublicAssistantAskInput,
  type PublicAssistantAskResult,
  type PublicAssistantStreamSink,
};

export const PUBLIC_ASSISTANT_TIMEOUT_MS = (() => {
  const value = Number(process.env.WALKER_ASSISTANT_ASK_TIMEOUT_MS?.trim());
  return Number.isFinite(value) && value >= 1_000 ? value : 15_000;
})();

const ANSWER_PERSISTENCE_BUDGET_MS = 250;

type CitableSnapshot = Awaited<ReturnType<FsSiteContentIndex['loadCitableSnapshot']>>;
type ActiveControllerEntry = {
  controller: AbortController;
  anonHash: string;
  placementKey: string;
  scopeSlug: string;
};

@Injectable()
export class PublicAssistantService {
  private readonly budget: DailyBudgetTracker;
  private readonly jevFastPath: JevFastPathService;
  private readonly inFlight = new Map<string, Promise<PublicAssistantAskResult>>();
  private readonly activeControllers = new Map<string, ActiveControllerEntry>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfigPort,
    @Inject(RULE_ASSISTANT) private readonly fallback: AssistantRunnerPort,
    @Inject(PrismaAssistantRepository) private readonly repo: PrismaAssistantRepository,
    @Inject(InMemoryRateLimiter) private readonly rateLimit: InMemoryRateLimiter,
    @Inject(AssistantEventRecorder) private readonly events: AssistantEventRecorder,
    @Inject(FsSiteContentIndex) private readonly content: FsSiteContentIndex,
    @Inject(PrismaConversationRepository) private readonly conversations: PrismaConversationRepository,
    @Optional() @Inject(JevFastPathService) jevFastPath?: JevFastPathService,
    @Optional() @Inject(ASSISTANT_RUNNER) private readonly defaultRunner?: AssistantRunnerPort,
  ) {
    this.jevFastPath = jevFastPath ?? new JevFastPathService();
    this.budget = new DailyBudgetTracker(resolveAssistantDailyLimit());
  }

  ask(input: PublicAssistantAskInput): Promise<PublicAssistantAskResult> {
    return this.once(input, () => this.run(input));
  }

  askStream(
    input: PublicAssistantAskInput,
    sink: PublicAssistantStreamSink,
  ): Promise<PublicAssistantAskResult> {
    return this.once(input, () => this.run(input, sink), sink);
  }

  async placementManifest(placementKey: string, scopeSlug: string): Promise<PublicPlacementManifest> {
    const placement = findPlacement(placementKey);
    if (!placement) throw new ApiError('placement-not-found', 404, '找不到这个访客位置');
    const aiEnabled = this.config.isAiEnabled();
    const unavailable: PublicPlacementManifest = {
      placementKey,
      scopeSlug,
      label: placement.label,
      available: false,
      aiEnabled,
      generation: null,
      defaultMemberKey: null,
      members: [],
    };
    if (supportsDefaultPublicRunner(placementKey) && this.defaultRunner && aiEnabled) {
      const snapshot = await this.content.loadCitableSnapshot().catch(() => null);
      if (snapshot && placementContentAvailable(placementKey, scopeSlug, snapshot.entries.map((entry) => entry.slug))) {
        const { key, name, revision, isDefault } = DEFAULT_WIKI_ASSISTANT;
        return { ...unavailable, available: true, generation: 0, defaultMemberKey: key, members: [{ key, name, revision, isDefault }] };
      }
    }
    return unavailable;
  }

  private historyDeployments() {
    return {
      publicHistoryMembers: async (placementKey: string): Promise<PublicDeploymentHistoryAccess> => {
        if (!findPlacement(placementKey)) throw new ApiError('placement-not-found', 404, '找不到这个访客位置');
        const revisions = new Map<string, { name: string; revision: number }>();
        if (this.defaultRunner && supportsDefaultPublicRunner(placementKey)) {
          revisions.set(DEFAULT_WIKI_ASSISTANT.agentRevisionId, {
            name: DEFAULT_WIKI_ASSISTANT.name,
            revision: DEFAULT_WIKI_ASSISTANT.revision,
          });
        }
        return { generation: null, revisions };
      },
    };
  }

  conversationHistory(anonId: string, placementKey: string, scopeSlug: string): Promise<PublicConversationHistory> {
    return loadVisitorConversationHistory(
      { content: this.content, conversations: this.conversations, deployments: this.historyDeployments() },
      anonId,
      placementKey,
      scopeSlug,
    );
  }

  stopMessage(anonId: string, placementKey: string, scopeSlug: string, messageId: string): Promise<PublicAssistantStopStatus> {
    return stopVisitorMessage(
      {
        conversations: this.conversations,
        abortInFlight: (anonHash, id) => {
          const entry = this.activeControllers.get(`${anonHash}:${id}`);
          if (!entry) return false;
          entry.controller.abort();
          return true;
        },
      },
      anonId,
      placementKey,
      scopeSlug,
      messageId,
    );
  }

  /** 会话删除前中止同一会话下的在途公开生成请求。 */
  abortConversation(anonHash: string, placementKey: string, scopeSlug: string): void {
    for (const entry of this.activeControllers.values()) {
      if (entry.anonHash === anonHash && entry.placementKey === placementKey && entry.scopeSlug === scopeSlug) {
        entry.controller.abort();
      }
    }
  }

  recordInteraction(anonId: string, ipKey: string, raw: unknown) {
    return recordVisitorInteraction({
      rateLimit: this.rateLimit, content: this.content, conversations: this.conversations,
      deployments: this.historyDeployments(), repo: this.repo, events: this.events,
      placementManifest: (placementKey, scopeSlug) => this.placementManifest(placementKey, scopeSlug),
      waitOptional: (work, fallback) => this.waitForOptionalValue(work, fallback),
    }, anonId, ipKey, raw);
  }

  async markSent(anonId: string, messageId: string): Promise<boolean> {
    try { return await this.conversations.setAssistantDeliveryForVisitor(messageId, hashAnonId(anonId), 'sent'); }
    catch { return false; }
  }

  async markUnknown(anonId: string, messageId: string): Promise<boolean> {
    try { return await this.conversations.setAssistantDeliveryForVisitor(messageId, hashAnonId(anonId), 'unknown'); }
    catch { return false; }
  }

  async acknowledgeMessage(anonId: string, messageId: string) {
    if (!MESSAGE_ID_RE.test(messageId)) throw validationError('message-id-invalid');
    const outcome = await this.conversations.acknowledgeMessage(messageId, hashAnonId(anonId));
    if (outcome === 'not-found') throw new ApiError('assistant-message-not-found', 404, '找不到这条消息');
    if (outcome === 'not-sent') throw new ApiError('assistant-message-not-sent', 409, '消息尚未发送');
    return { acknowledged: true, duplicate: outcome === 'duplicate' };
  }

  private once(
    input: PublicAssistantAskInput,
    run: () => Promise<PublicAssistantAskResult>,
    stream?: PublicAssistantStreamSink,
  ): Promise<PublicAssistantAskResult> {
    if (!input.requestKey) return run();
    const key = `${hashAnonId(input.anonId)}\n${input.requestKey}\n${input.placementKey ?? ''}\n${input.scopeSlug ?? ''}\n${input.memberKey ?? ''}\n${input.deploymentGeneration ?? ''}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing.then((result) => {
      replayStreamFrames(result, stream);
      return result;
    });
    const pending = Promise.resolve().then(run).finally(() => { this.inFlight.delete(key); });
    this.inFlight.set(key, pending);
    return pending;
  }

  private async deliverSyncResult(options: {
    input: PublicAssistantAskInput; gate: PublicAssistantGate; delivery: AnswerDelivery;
    result: AssistantRunResult; agentRevisionId?: string; emitDelta?: boolean;
  }): Promise<PublicAssistantAskResult> {
    const { input, gate, delivery, result, agentRevisionId, emitDelta = true } = options;
    if (emitDelta) delivery.emitDelta(result.answer);
    await this.waitForAnswerPersistence(delivery.waitWrites());
    const finished = await this.finish({
      input, gate, result, ...(agentRevisionId ? { agentRevisionId } : {}), runId: null, conversation: delivery.state.conversation,
    });
    delivery.emitDone(finished);
    return finished;
  }

  private async fallbackAnswer(options: {
    input: PublicAssistantAskInput; gate: PublicAssistantGate; delivery: AnswerDelivery; reason: DegradeReason;
  }): Promise<PublicAssistantAskResult> {
    const { input, gate, delivery, reason } = options;
    const result = await this.rule({
      sessionId: null, text: gate.redactedText, visitorKey: gate.anonHash, ...(input.signal ? { signal: input.signal } : {}),
    }, reason);
    return this.deliverSyncResult({ input, gate, delivery, result });
  }

  private async runDefaultRunner(options: {
    input: PublicAssistantAskInput; gate: PublicAssistantGate; delivery: AnswerDelivery;
    snapshot: CitableSnapshot; citableSlugs: ReadonlySet<string>; scopeSlug: string;
    sessionId: string | null; signal: AbortSignal;
    fallbackResult: (reason: DegradeReason) => Promise<PublicAssistantAskResult>;
  }): Promise<PublicAssistantAskResult> {
    const { input, gate, delivery, snapshot, citableSlugs, scopeSlug, sessionId, signal, fallbackResult } = options;
    const agentRevisionId = DEFAULT_WIKI_ASSISTANT.agentRevisionId;
    const startedAt = Date.now();
    let outcome: Awaited<ReturnType<typeof invokeDefaultPostAssistant>>;
    try {
      outcome = await invokeDefaultPostAssistant({
        runner: this.defaultRunner!, sessionId, scopeSlug, entries: snapshot.entries, citableSlugs,
        redactedText: gate.redactedText, visitorKey: gate.anonHash, signal, emitDelta: delivery.emitDelta,
      });
    } catch {
      if (signal.aborted) {
        const reason = input.signal?.aborted ? 'client-abort' : 'user-stopped';
        return deliverStoppedAnswer({ conversations: this.conversations }, { gate, delivery, reason, sessionId, startedAt });
      }
      return fallbackResult('runtime-error');
    }
    const { result, emittedDelta } = outcome;
    if (signal.aborted) {
      const reason = input.signal?.aborted ? 'client-abort' : 'user-stopped';
      return deliverStoppedAnswer({ conversations: this.conversations }, { gate, delivery, reason, sessionId, startedAt: outcome.startedAt });
    }
    if (delivery.state.conversation && result.aiUsedFlag && result.sessionId) {
      await this.waitForAnswerPersistence(this.conversations.linkSdkSession({
        id: stableAssistantId(delivery.state.conversation.id, agentRevisionId, 'conversation-sdk'),
        conversationId: delivery.state.conversation.id, agentRevisionId, sdkSessionId: result.sessionId,
      }).catch(() => {}));
    }
    return this.deliverSyncResult({
      input, gate, delivery, result, ...(result.aiUsedFlag ? { agentRevisionId } : {}), emitDelta: !emittedDelta,
    });
  }

  private async run(
    input: PublicAssistantAskInput,
    stream?: PublicAssistantStreamSink,
  ): Promise<PublicAssistantAskResult> {
    const gate = await this.preflight(input);
    const logicalConversationId = resolveLogicalConversationId(input, gate.anonHash);
    const aiEnabled = this.config.isAiEnabled();
    const placementKey = input.placementKey?.trim() ?? '';
    const scopeSlug = input.scopeSlug?.trim() ?? '';
    const canUseDefaultRunner = Boolean(
      aiEnabled && supportsDefaultPublicRunner(placementKey) && scopeSlug && this.defaultRunner,
    );
    if (gate.duplicate) {
      return deliverDuplicateAnswer(
        {
          conversations: this.conversations,
          ensureConversation: () => ensureVisitorConversation(this.conversations, input, gate),
        },
        { gate, prior: gate.duplicate, modelAvailable: canUseDefaultRunner, stream },
      );
    }
    const conversation = await this.waitForOptionalValue(ensureVisitorConversation(this.conversations, input, gate), null);
    emitAcceptedFrame(gate, stream);
    const delivery = createAnswerDelivery({ conversations: this.conversations }, gate, stream, conversation);
    const fallbackResult = (reason: DegradeReason) => this.fallbackAnswer({ input, gate, delivery, reason });

    if (this.jevFastPath.isEnabled()) {
      const fastPath = await this.jevFastPath.check(gate.redactedText);
      if (fastPath) return this.deliverSyncResult({ input, gate, delivery, result: fastPath.result });
    }

    if (!aiEnabled) return fallbackResult('ai-disabled');
    if (!placementKey || !scopeSlug || !canUseDefaultRunner) {
      return fallbackResult('deployment-disabled');
    }

    let snapshot;
    try {
      snapshot = await this.content.loadCitableSnapshot();
    } catch {
      return fallbackResult('snapshot-unavailable');
    }
    const citableSlugs = new Set(snapshot.entries.map((item) => item.slug));
    if (!placementContentAvailable(placementKey, scopeSlug, [...citableSlugs])) {
      return fallbackResult('content-not-citable');
    }
    const agentRevisionId = DEFAULT_WIKI_ASSISTANT.agentRevisionId;
    delivery.state.conversation = await attachConversationAttempt(this.conversations, delivery.state.conversation, gate, agentRevisionId);
    const budget = await this.useBudget(gate.actorType, delivery.state.conversation?.id ?? logicalConversationId);
    if (budget.reason) return fallbackResult(budget.reason);
    const sessionId = delivery.state.conversation
      ? await this.conversations.sdkSessionFor(delivery.state.conversation.id, agentRevisionId).catch(() => null)
      : await this.ownedRuntimeSession(input, gate.anonHash, agentRevisionId);

    const controller = new AbortController();
    const onInputAbort = () => controller.abort();
    if (input.signal?.aborted) controller.abort();
    else input.signal?.addEventListener('abort', onInputAbort, { once: true });
    const controllerKey = `${gate.anonHash}:${gate.messageId}`;
    this.activeControllers.set(controllerKey, { controller, anonHash: gate.anonHash, placementKey, scopeSlug });
    try {
      return await this.runDefaultRunner({
        input, gate, delivery, snapshot, citableSlugs, scopeSlug, sessionId, signal: controller.signal, fallbackResult,
      });
    } finally {
      this.activeControllers.delete(controllerKey);
      input.signal?.removeEventListener('abort', onInputAbort);
    }
  }

  private preflight(input: PublicAssistantAskInput): Promise<PublicAssistantGate> {
    return preflightVisitorAsk({
      rateLimit: this.rateLimit, conversations: this.conversations, repo: this.repo,
      safeEvent: (event) => { void this.safeEvent(event); },
      waitOptional: (work, fallback) => this.waitForOptionalValue(work, fallback),
    }, input);
  }

  private async ownedRuntimeSession(
    input: PublicAssistantAskInput,
    anonHash: string,
    agentRevisionId: string,
  ): Promise<string | null> {
    if (!input.sessionId) return null;
    try {
      const owner = await this.waitForOptionalValue(this.repo.findSession(input.sessionId), null);
      return owner?.anonId === anonHash && owner.runner === 'harness' && owner.agentRevisionId === agentRevisionId
        ? input.sessionId
        : null;
    } catch {
      return null;
    }
  }

  private async useBudget(actorType: PublicAssistantGate['actorType'], conversationId: string | null): Promise<{ reason: DegradeReason | null }> {
    const dateKey = todayCN();
    const { exceeded, storageFailed } = await this.budget.consume(dateKey, () =>
      this.waitForOptionalValue(this.repo.bumpRequests(dateKey), null),
    );
    if (storageFailed) {
      void this.safeEvent({ featureKey: 'assistant.ask', event: 'fail', actorType, failCode: 'budget-storage-failed', conversationId });
    }
    if (exceeded) {
      void this.safeEvent({ featureKey: 'assistant.ask', event: 'fail', actorType, failCode: 'budget-exceeded', conversationId });
      return { reason: 'budget-exceeded' };
    }
    return { reason: null };
  }

  private async rule(
    input: { sessionId: string | null; text: string; visitorKey: string; signal?: AbortSignal },
    degradeReason: DegradeReason,
  ): Promise<AssistantRunResult> {
    return { ...(await this.fallback.ask(input)), degradeReason };
  }

  private finish(options: {
    input: PublicAssistantAskInput;
    gate: PublicAssistantGate;
    result: AssistantRunResult;
    agentRevisionId?: string;
    runId: string | null;
    conversation: ConversationContext | null;
  }): Promise<PublicAssistantAskResult> {
    return finishPublicAssistantRun(
      {
        conversations: this.conversations,
        repo: this.repo,
        waitPersistence: (work) => this.waitForAnswerPersistence(work),
        safeEvent: (event) => this.safeEvent(event),
        resolvedConversationId: options.conversation?.id ?? resolveLogicalConversationId(options.input, options.gate.anonHash),
      },
      options,
    );
  }

  private safeEvent(input: {
    featureKey: string;
    event: 'expose' | 'attempt' | 'success' | 'fail';
    actorType: 'guest' | 'user' | 'owner';
    failCode?: string | null;
    props?: Record<string, unknown> | null;
    conversationId?: string | null;
  }) {
    const id = newId();
    return this.events.record({ id, eventId: id, ...input, conversationId: input.conversationId ?? null }).then(() => {}).catch(() => {});
  }

  private waitForAnswerPersistence(work: Promise<unknown>): Promise<void> {
    return this.waitForOptionalValue(work, undefined).then(() => {});
  }

  private waitForOptionalValue<T>(work: Promise<T>, fallback: T): Promise<T> {
    return raceWithBudget(work, ANSWER_PERSISTENCE_BUDGET_MS, fallback, true);
  }
}
