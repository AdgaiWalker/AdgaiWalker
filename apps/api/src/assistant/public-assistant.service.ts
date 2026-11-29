import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  placementContentAvailable,
  supportsDefaultPublicRunner,
  type AssistantRunResult,
  type DegradeReason,
  type PublicConversationHistory,
  type PublicAssistantStopStatus,
  type PublicPlacementManifest,
} from '@walker/shared';
import { newId } from '../common/ids';
import { ApiError, getApiErrorCode, validationError } from '../common/http-error';
import { hashAnonId } from '../auth/anon-cookie';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { RATE_LIMIT, type RateLimitPort } from '../ports/rate-limit.port';
import { ASSISTANT_REPOSITORY, type AssistantRepositoryPort } from '../ports/assistant.repository';
import { ASSISTANT_RUNNER, RULE_ASSISTANT, type AssistantRunnerPort } from '../ports/assistant-runner.port';
import { SITE_CONTENT_INDEX, type SiteContentIndexPort } from '../ports/site-content-index.port';
import { CONVERSATION_REPOSITORY, type ConversationRepositoryPort } from '../ports/conversation.repository';
import { ASSISTANT_EVENT_RECORDER, type AssistantEventRecorderPort } from '../ports/assistant-event-recorder.port';
import { AgentExecutionService, type PublicChatExecutionResult } from '../execution/agent-execution.service';
import { DeploymentService } from '../deployments/deployment.service';
import { buildFirstTurnPrompt } from './public-assistant-prompt';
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
import {
  completePublicModelAnswer,
  executePublicModelChat,
  finishPublicAssistantRun,
} from './public-assistant-completion';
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
  withDefaultHistoryMember,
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

type PublicDeployment = NonNullable<Awaited<ReturnType<DeploymentService['resolvePublicMember']>>>;
type CitableSnapshot = Awaited<ReturnType<SiteContentIndexPort['loadCitableSnapshot']>>;

@Injectable()
export class PublicAssistantService {
  private readonly budget: DailyBudgetTracker;
  private readonly jevFastPath: JevFastPathService;
  private readonly inFlight = new Map<string, Promise<PublicAssistantAskResult>>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfigPort,
    @Inject(AgentExecutionService) private readonly execution: AgentExecutionService,
    @Inject(DeploymentService) private readonly deployments: DeploymentService,
    @Inject(RULE_ASSISTANT) private readonly fallback: AssistantRunnerPort,
    @Inject(ASSISTANT_REPOSITORY) private readonly repo: AssistantRepositoryPort,
    @Inject(RATE_LIMIT) private readonly rateLimit: RateLimitPort,
    @Inject(ASSISTANT_EVENT_RECORDER) private readonly events: AssistantEventRecorderPort,
    @Inject(SITE_CONTENT_INDEX) private readonly content: SiteContentIndexPort,
    @Inject(CONVERSATION_REPOSITORY) private readonly conversations: ConversationRepositoryPort,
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

  /** 管理侧问题池：倒序列表（转题苗由后台人工触发） */
  listRuns(limit = 50) {
    return this.repo.listRuns(limit);
  }

  async placementManifest(placementKey: string, scopeSlug: string): Promise<PublicPlacementManifest> {
    const manifest = await this.deployments.publicManifest(placementKey, scopeSlug);
    const aiEnabled = this.config.isAiEnabled();
    if (
      !manifest.available &&
      supportsDefaultPublicRunner(placementKey) &&
      this.defaultRunner &&
      aiEnabled
    ) {
      const snapshot = await this.content.loadCitableSnapshot().catch(() => null);
      if (snapshot && placementContentAvailable(placementKey, scopeSlug, snapshot.entries.map((entry) => entry.slug))) {
        const { key, name, revision, isDefault } = DEFAULT_WIKI_ASSISTANT;
        return { ...manifest, aiEnabled, available: true, generation: 0, defaultMemberKey: key, members: [{ key, name, revision, isDefault }] };
      }
    }
    return { ...manifest, aiEnabled };
  }

  private historyDeployments() {
    return withDefaultHistoryMember(this.deployments, this.defaultRunner ? DEFAULT_WIKI_ASSISTANT : null);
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
    return stopVisitorMessage({ conversations: this.conversations, execution: this.execution }, anonId, placementKey, scopeSlug, messageId);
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

  private async resolvePublicDeployment(
    input: PublicAssistantAskInput,
    aiEnabled: boolean,
    placementKey: string,
    scopeSlug: string,
    logicalConversationId: string | null,
  ): Promise<{ deployment: PublicDeployment | null; storageFailed: boolean; canUseDefaultRunner: boolean }> {
    let deployment: PublicDeployment | null = null;
    let storageFailed = false;
    if (aiEnabled && placementKey && scopeSlug) {
      try {
        deployment = await this.waitForOrTimeout(this.deployments.resolvePublicMember(
          placementKey,
          scopeSlug,
          input.memberKey ?? null,
          input.deploymentGeneration ?? null,
        ), null);
      } catch (error) {
        const candidate = getApiErrorCode(error) ?? '';
        if (error instanceof ApiError && candidate !== 'public-readiness-blocked') throw error;
        storageFailed = true;
        void this.safeEvent({ featureKey: 'assistant.ask', event: 'fail', actorType: 'guest', failCode: 'deployment-storage-failed', conversationId: logicalConversationId });
      }
    }
    const canUseDefaultRunner = Boolean(
      aiEnabled &&
      !deployment &&
      !storageFailed &&
      supportsDefaultPublicRunner(placementKey) &&
      scopeSlug &&
      this.defaultRunner,
    );
    return { deployment, storageFailed, canUseDefaultRunner };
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
    sessionId: string | null; fallbackResult: (reason: DegradeReason) => Promise<PublicAssistantAskResult>;
  }): Promise<PublicAssistantAskResult> {
    const { input, gate, delivery, snapshot, citableSlugs, scopeSlug, sessionId, fallbackResult } = options;
    const agentRevisionId = DEFAULT_WIKI_ASSISTANT.agentRevisionId;
    let outcome: Awaited<ReturnType<typeof invokeDefaultPostAssistant>>;
    try {
      outcome = await invokeDefaultPostAssistant({
        runner: this.defaultRunner!, sessionId, scopeSlug, entries: snapshot.entries, citableSlugs,
        redactedText: gate.redactedText, visitorKey: gate.anonHash, signal: input.signal, emitDelta: delivery.emitDelta,
      });
    } catch { return fallbackResult('runtime-error'); }
    const { result, emittedDelta, startedAt } = outcome;
    if (result.degradeReason === 'client-abort' && input.signal?.aborted) {
      return deliverStoppedAnswer({ conversations: this.conversations }, { gate, delivery, reason: 'client-abort', sessionId, startedAt });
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
    const { deployment, canUseDefaultRunner } = await this.resolvePublicDeployment(
      input, aiEnabled, placementKey, scopeSlug, logicalConversationId,
    );
    if (gate.duplicate) {
      return deliverDuplicateAnswer(
        {
          conversations: this.conversations,
          ensureConversation: () => ensureVisitorConversation(this.conversations, input, gate),
        },
        { gate, prior: gate.duplicate, modelAvailable: aiEnabled && (Boolean(deployment) || canUseDefaultRunner), stream },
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
    if (!placementKey || !scopeSlug || (!deployment && !canUseDefaultRunner)) {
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
    const agentRevisionId = deployment?.agentRevisionId ?? DEFAULT_WIKI_ASSISTANT.agentRevisionId;
    delivery.state.conversation = await attachConversationAttempt(this.conversations, delivery.state.conversation, gate, agentRevisionId);
    const budget = await this.useBudget(gate.actorType, delivery.state.conversation?.id ?? logicalConversationId);
    if (budget.reason) return fallbackResult(budget.reason);
    const sessionId = delivery.state.conversation
      ? await this.conversations.sdkSessionFor(delivery.state.conversation.id, agentRevisionId).catch(() => null)
      : await this.ownedRuntimeSession(input, gate.anonHash, agentRevisionId);
    if (!deployment) {
      return this.runDefaultRunner({ input, gate, delivery, snapshot, citableSlugs, scopeSlug, sessionId, fallbackResult });
    }
    const prompt = sessionId ? gate.redactedText : buildFirstTurnPrompt(snapshot.entries, gate.redactedText, null);
    const startedAt = Date.now();
    let execution: PublicChatExecutionResult;
    try {
      execution = await executePublicModelChat(
        { execution: this.execution, conversations: this.conversations },
        {
          input, gate, delivery, logicalConversationId, deployment, snapshot, placementKey, scopeSlug, prompt, sessionId,
          deadlineAt: new Date(startedAt + PUBLIC_ASSISTANT_TIMEOUT_MS),
        },
      );
    } catch {
      return fallbackResult('runtime-error');
    }

    if (execution.outcome === 'degraded') {
      if (execution.reason === 'client-abort' || execution.reason === 'user-stopped') {
        return deliverStoppedAnswer(
          { conversations: this.conversations },
          { gate, delivery, reason: execution.reason, sessionId, startedAt },
        );
      }
      return fallbackResult(execution.reason);
    }

    return completePublicModelAnswer(
      {
        conversations: this.conversations,
        waitPersistence: (work) => this.waitForAnswerPersistence(work),
        fallbackAnswer: (reason) => fallbackResult(reason),
        finish: (opts) => this.finish({ input, gate, ...opts }),
      },
      { delivery, agentRevisionId: deployment.agentRevisionId, execution, citableSlugs, startedAt },
    );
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

  private waitForOrTimeout<T>(work: Promise<T>, fallback: T): Promise<T> {
    return raceWithBudget(work, ANSWER_PERSISTENCE_BUDGET_MS, fallback, false);
  }
}
