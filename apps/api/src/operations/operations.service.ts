import { Inject, Injectable, Optional } from "@nestjs/common";
import type { OpsAgent, OpsCapabilities, OpsOverviewStats } from "@walker/shared";
import {
  countAnswers,
  countAsks,
  isOpsStatsWindow,
  resolveStatsWindow,
  summarizeUsage,
} from "@walker/shared";
import { ApiError, storageUnavailable } from "../common/http-error";
import { ContentLedgerService } from "../content-ledger/content-ledger.service";
import { AGENT_EXECUTION_REPOSITORY, type AgentExecutionRepositoryPort } from "../ports/agent-execution.repository";
import { AGENT_REVISION_REPOSITORY, type AgentRevisionRepositoryPort } from "../ports/agent-revision.repository";
import { CONTENT_FILE_REPOSITORY, type ContentFileRepositoryPort } from "../ports/content-file.repository";
import { CONTENT_MUTATION_SERVICE, type ContentMutationPort } from "../ports/content-mutation.port";
import { CONTENT_RELEASE_REPOSITORY, type ContentReleaseRepositoryPort } from "../ports/content-release.repository";
import { CONVERSATION_QUERY_REPOSITORY, type ConversationQueryRepositoryPort } from "../ports/conversation-query.repository";
import { DEPLOYMENT_REPOSITORY, type DeploymentRepositoryPort } from "../ports/deployment.repository";
import { OPERATIONS_READ, type OperationsReadPort } from "../ports/operations-read.repository";
import { PRISMA, type PrismaPort } from "../ports/prisma.port";
import {
  buildCapabilitiesItems,
  buildOverviewDrilldowns,
  buildOverviewProvenance,
  summarizeLedgerStates,
} from "./operations-overview.helper";

@Injectable()
export class OperationsService {
  constructor(
    @Inject(AGENT_REVISION_REPOSITORY)
    private readonly agentsRepository: AgentRevisionRepositoryPort,
    @Inject(CONTENT_FILE_REPOSITORY)
    private readonly content: ContentFileRepositoryPort,
    @Inject(OPERATIONS_READ) private readonly records: OperationsReadPort,
    @Inject(AGENT_EXECUTION_REPOSITORY) private readonly executions: AgentExecutionRepositoryPort,
    @Inject(DEPLOYMENT_REPOSITORY) private readonly deployments: DeploymentRepositoryPort,
    @Inject(CONVERSATION_QUERY_REPOSITORY) private readonly conversations: ConversationQueryRepositoryPort,
    @Inject(PRISMA) private readonly prisma: PrismaPort,
    @Optional() @Inject(ContentLedgerService) private readonly ledger?: ContentLedgerService,
    @Optional() @Inject(CONTENT_RELEASE_REPOSITORY)
    private readonly releasesRepo?: ContentReleaseRepositoryPort,
    @Optional() @Inject(CONTENT_MUTATION_SERVICE)
    private readonly mutations?: ContentMutationPort,
  ) {}

  async capabilities(): Promise<OpsCapabilities> {
    // 真正检查读用例：SELECT 1 成功不代表所需数据表存在。
    const [agents, runs, content, execution, deployment, conversations] = await Promise.allSettled([
      Promise.resolve().then(() => this.agentsRepository.list()),
      Promise.resolve().then(() => this.records.runs({ page: 1, pageSize: 1 })),
      this.content.list(),
      Promise.resolve().then(() => this.executions.countOccupying()),
      Promise.resolve().then(() => this.deployments.list()),
      Promise.resolve().then(() => this.conversations.health()),
    ]);
    const contentReady = content.status === "fulfilled";
    const db = this.prisma.getClient();
    const contentWriteReady = Boolean(contentReady && db && this.mutations);
    return {
      checkedAt: new Date().toISOString(),
      database: "sqlite",
      items: buildCapabilitiesItems({
        contentReady,
        agentsReady: agents.status === "fulfilled",
        runsReady: runs.status === "fulfilled",
        executionReady: execution.status === "fulfilled",
        deploymentReady: deployment.status === "fulfilled",
        conversationsReady: conversations.status === "fulfilled",
        contentWriteReady,
        contentPublishReady: Boolean(contentWriteReady && this.releasesRepo),
      }),
    };
  }

  /** 可追溯的运营统计（O06）：按唯一实体计数，缺失不记 0，分母为 0 不造比率。 */
  async overview(input: { window?: string } = {}): Promise<OpsOverviewStats> {
    const db = this.prisma.getClient();
    if (!db) throw storageUnavailable();
    const window = isOpsStatsWindow(input.window) ? input.window : '7d';
    const now = new Date();
    const { from, to, hours } = resolveStatsWindow(window, now);
    const range = { gte: new Date(from), lte: new Date(to) };

    const [visitorMessages, turns, attempts, clues] = await Promise.all([
      db.conversationMessage.findMany({
        where: { role: 'visitor', createdAt: range },
        select: { id: true, turnId: true, turn: { select: { conversationId: true } } },
      }),
      db.conversationTurn.findMany({ where: { createdAt: range }, select: { id: true } }),
      db.conversationAttempt.groupBy({ by: ['turnId'], where: { createdAt: range }, _count: { _all: true } }),
      db.clue.findMany({ where: { createdAt: range }, select: { id: true, anonId: true } }),
    ]);

    const inWindowTurnIds = new Set(turns.map((turn) => turn.id));
    const attemptCountByTurn = attempts
      .filter((row) => inWindowTurnIds.has(row.turnId))
      .map((row) => row._count._all);

    const asks = countAsks({
      visitorMessageIds: [...visitorMessages.map((m) => m.id), ...clues.map((c) => `clue:${c.id}`)],
      conversationIds: [...visitorMessages.map((m) => m.turn.conversationId), ...clues.map((c) => (c.anonId ? `anon:${c.anonId}` : `clue:${c.id}`))],
      turnIds: [...turns.map((t) => t.id), ...clues.map((c) => `turn:${c.id}`)],
      attemptCountByTurn,
    });

    const [assistantMessages, runs] = await Promise.all([
      db.conversationMessage.findMany({
        where: { role: 'assistant', createdAt: range },
        select: { delivery: true },
      }),
      db.executionRun.findMany({
        where: { createdAt: range },
        select: { id: true, origin: true, state: true, tokensIn: true, tokensOut: true },
      }),
    ]);

    const publicRuns = runs.filter((run) => run.origin === 'public');
    const runIds = publicRuns.map((run) => run.id);
    const assistantRuns = runIds.length
      ? await db.assistantRun.findMany({
          where: { traceId: { in: runIds } },
          select: { traceId: true, aiUsedFlag: true, degradeReason: true },
        })
      : [];
    const assistantByTrace = new Map(assistantRuns.map((run) => [run.traceId ?? '', run]));

    const answerRuns = publicRuns.map((run) => {
      const matched = assistantByTrace.get(run.id);
      return {
        state: run.state,
        aiUsedFlag: matched?.aiUsedFlag ?? null,
        degradeReason: matched?.degradeReason ?? null,
      };
    });
    const clueRuns = clues.map(() => ({ state: 'SUCCEEDED', aiUsedFlag: true, degradeReason: null }));
    const clueDelivery = clues.map(() => ({ delivery: 'ack' }));
    const answers = countAnswers({
      assistantMessages: [...assistantMessages, ...clueDelivery],
      runs: [...answerRuns, ...clueRuns],
    });
    const usage = summarizeUsage(runs);

    const [openActions, dueActions, occurrences, resolvedRows, changes, releases, published, ledger] = await Promise.all([
      db.action.count({ where: { status: 'OPEN' } }),
      db.action.count({ where: { status: 'OPEN', dueAt: { not: null, lte: now } } }),
      db.reminderOccurrence.count({ where: { createdAt: range } }),
      db.reminderOccurrence.groupBy({ by: ['outcome'], where: { resolvedAt: range }, _count: { _all: true } }),
      db.contentChange.count({ where: { createdAt: range } }),
      db.contentRelease.count({ where: { createdAt: range } }),
      db.contentRelease.count({ where: { createdAt: range, stage: 'PUBLISHED' } }),
      this.ledger ? this.ledger.ledger() : Promise.resolve(null),
    ]);
    const resolvedMap = new Map(resolvedRows.map((row) => [row.outcome, row._count._all]));
    const { stages, versionStates } = summarizeLedgerStates(ledger);
    const publicationAvailable = ledger?.publicationAvailable ?? false;

    return {
      provenance: buildOverviewProvenance({
        window,
        from,
        to,
        hours,
        usageCoverage: usage.coverage,
        answerRunsCount: answerRuns.length,
        unknownAnswers: answers.unknown,
        publicationAvailable,
      }),
      asks,
      answers,
      usage,
      reminders: {
        open: openActions,
        overdue: dueActions,
        occurrencesCreated: occurrences,
        resolved: {
          done: resolvedMap.get('DONE') ?? 0,
          snoozed: resolvedMap.get('SNOOZED') ?? 0,
          ignored: resolvedMap.get('IGNORED') ?? 0,
        },
      },
      content: { changes, releases, published, publicationAvailable, stages, versionStates },
      drilldowns: buildOverviewDrilldowns({
        visitorMessages: asks.visitorMessages,
        dueActions,
        openActions,
        failedAnswers: answers.failed,
        stages,
        versionStates,
        publicationAvailable,
      }),
    };
  }

  async agents(): Promise<{ items: OpsAgent[]; total: number }> {
    const items = await this.agentsRepository.list();
    return { items, total: items.length };
  }

  runs(input: { page: number; pageSize: number; agentId?: string }) {
    return this.records.runs(input);
  }

  async run(id: string) {
    const row = await this.records.run(id);
    if (!row) throw new ApiError("run-not-found", 404, "找不到这条运行记录");
    return row;
  }

  async guestQuotaStats(): Promise<{ activeGuests: number; totalExhausted: number }> {
    const db = this.prisma.getClient();
    if (!db) return { activeGuests: 0, totalExhausted: 0 };
    const now = new Date();
    const [activeGuests, all] = await Promise.all([
      db.guestQuota.count({ where: { expiresAt: { gt: now } } }),
      db.guestQuota.findMany({ select: { usedCount: true } }),
    ]);
    const quota = Number(process.env.WALKER_GUEST_INTAKE_QUOTA) || 15;
    const totalExhausted = all.filter((r) => r.usedCount >= quota).length;
    return { activeGuests, totalExhausted };
  }

  async resetAllGuestQuotas(): Promise<void> {
    const db = this.prisma.getClient();
    if (!db) return;
    await db.guestQuota.deleteMany({});
  }
}
