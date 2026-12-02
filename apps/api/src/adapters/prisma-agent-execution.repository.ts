import {
  Inject,
  Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { canTransitionRun,
  isRunTerminal,
  SLOT_OCCUPYING_STATES,
  type RunState } from '@walker/shared';
import { storageUnavailable } from '../common/http-error';
import { PrismaAdapter,
} from './prisma.adapter';
import type {
  AgentExecutionDraft,
  AgentExecutionRepositoryPort,
} from '../ports/agent-execution.repository';
import {
  assertBoundedLimit,
  isRetryableEventWriteError,
  mapExecutionRun,
  matchesExecutionDraft,
} from './agent-execution.mapper';
import { registerLogResource } from './log-resource.writer';

type ExecutionDb = Pick<Prisma.TransactionClient,
  'executionRun' | 'executionSchedule' | 'agentRevision' | 'processRecord' | 'executionEvent' | 'executionQuotaHold' | 'conversationAttempt' | 'conversationLogResource' | 'deletionTombstone'> & {
  $executeRaw: Prisma.TransactionClient['$executeRaw'];
  $queryRawUnsafe: Prisma.TransactionClient['$queryRawUnsafe'];
};

export class IdempotencyConflictError extends Error {
  constructor() { super('同一请求键对应不同执行内容'); }
}

@Injectable()
export class PrismaAgentExecutionRepository implements AgentExecutionRepositoryPort {
  constructor(@Inject(PrismaAdapter) private readonly prisma: { getClient(): ExecutionDb | null }) {}

  private db() {
    const db = this.prisma.getClient();
    if (!db) throw storageUnavailable();
    return db;
  }

  /** 进程内按 runId 串行化事件写入的链尾（见 appendEvent 的并发说明）。 */
  private readonly eventChains = new Map<string, Promise<unknown>>();

  private serializeByKey<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.eventChains.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.then(() => undefined, () => undefined);
    this.eventChains.set(key, tail);
    void tail.then(() => {
      if (this.eventChains.get(key) === tail) this.eventChains.delete(key);
    });
    return run;
  }

  private transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const client = this.db() as ExecutionDb & {
      $transaction?: <Result>(
        callback: (tx: Prisma.TransactionClient) => Promise<Result>,
        options?: { maxWait?: number; timeout?: number },
      ) => Promise<Result>;
    };
    return client.$transaction
      ? client.$transaction(work, { maxWait: 10_000, timeout: 15_000 })
      : work(client as unknown as Prisma.TransactionClient);
  }

  async submitIfAbsent(draft: AgentExecutionDraft) {
    const { conversationId, ...runDraft } = draft;
    try {
      const row = await this.transaction(async (tx) => {
        const created = await tx.executionRun.create({ data: { ...runDraft, resourceScope: runDraft.resourceScope ?? Prisma.DbNull } });
        await registerLogResource(tx, {
          conversationId: conversationId ?? null,
          resourceType: 'execution-run',
          resourceKey: created.id,
          resourceCreatedAt: created.createdAt,
        });
        return created;
      });
      return { run: mapExecutionRun(row), created: true };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const { conversationId: _conversationId, ...expectedDraft } = draft;
      const row = await this.db().executionRun.findUnique({
        where: { actorScope_requestKey: { actorScope: expectedDraft.actorScope, requestKey: expectedDraft.requestKey } },
      });
      if (!row || !matchesExecutionDraft(row, expectedDraft)) {
        throw new IdempotencyConflictError();
      }
      return { run: mapExecutionRun(row), created: false };
    }
  }

  async claim(id: string, owner: string, now: Date, leaseUntil: Date) {
    if (leaseUntil <= now) throw new Error('租约结束时间必须晚于领取时间');
    const [claimed] = await this.db().executionRun.updateManyAndReturn({
      where: { id, state: 'QUEUED', OR: [{ deadline: null }, { deadline: { gt: now } }] },
      data: { state: 'CLAIMED', leaseOwner: owner, leaseEpoch: { increment: 1 }, leaseUntil },
    });
    return claimed ? mapExecutionRun(claimed) : null;
  }

  async renewLease(id: string, owner: string, epoch: number, now: Date, leaseUntil: Date) {
    if (leaseUntil <= now) throw new Error('租约结束时间必须晚于续租时间');
    const changed = await this.db().executionRun.updateMany({
      where: {
        id, leaseOwner: owner, leaseEpoch: epoch,
        state: { in: ['CLAIMED', 'RUNNING'] }, leaseUntil: { gt: now },
      },
      data: { leaseUntil },
    });
    return changed.count === 1;
  }

  async setStateUnless(input: Parameters<AgentExecutionRepositoryPort['setStateUnless']>[0]) {
    if (!input.from.length || input.from.some((state) => !canTransitionRun(state, input.to))) {
      throw new Error('非法执行状态转换');
    }
    const terminal = isRunTerminal(input.to);
    const changed = await this.db().executionRun.updateMany({
      where: {
        id: input.id, state: { in: input.from }, leaseEpoch: input.epoch,
        ...(input.owner === undefined ? {} : { leaseOwner: input.owner }),
      },
      data: {
        state: input.to,
        ...(input.stopReason === undefined ? {} : { stopReason: input.stopReason }),
        ...(input.tokensIn === undefined ? {} : { tokensIn: input.tokensIn }),
        ...(input.tokensOut === undefined ? {} : { tokensOut: input.tokensOut }),
        ...(input.elapsedMs === undefined ? {} : { elapsedMs: input.elapsedMs }),
        ...(terminal ? { leaseOwner: null, leaseUntil: null } : {}),
      },
    });
    return changed.count === 1;
  }

  async findById(id: string) {
    const row = await this.db().executionRun.findUnique({ where: { id } });
    return row ? mapExecutionRun(row) : null;
  }

  async findByRequest(actorScope: string, requestKey: string) {
    const row = await this.db().executionRun.findUnique({ where: { actorScope_requestKey: { actorScope, requestKey } } });
    return row ? mapExecutionRun(row) : null;
  }

  async countWaiting(lane: Parameters<AgentExecutionRepositoryPort['countWaiting']>[0], now: Date) {
    return this.db().executionRun.count({
      where: {
        state: 'QUEUED',
        origin: { in: lane === 'public' ? ['public'] : ['admin', 'system'] },
        OR: [{ deadline: null }, { deadline: { gt: now } }],
      },
    });
  }

  countOccupying() {
    return this.db().executionRun.count({ where: { state: { in: [...SLOT_OCCUPYING_STATES] } } });
  }

  async lockSchedule() {
    await this.db().$queryRawUnsafe('PRAGMA busy_timeout = 5000');
    await this.db().$executeRaw`
      INSERT INTO "ExecutionSchedule" ("id", "consecutivePublicClaims") VALUES ('global', 0)
      ON CONFLICT("id") DO UPDATE SET "consecutivePublicClaims" = "consecutivePublicClaims"
    `;
  }

  async streak() {
    const row = await this.db().executionSchedule.findUnique({ where: { id: 'global' } });
    return row?.consecutivePublicClaims ?? 0;
  }

  async setStreak(value: number) {
    await this.db().executionSchedule.update({ where: { id: 'global' }, data: { consecutivePublicClaims: value } });
  }

  async locateRevision(revisionId: string) {
    const row = await this.db().agentRevision.findUnique({ where: { id: revisionId }, include: { agent: true } });
    if (!row) return null;
    const profile = row.toolProfile;
    const toolProfile = profile && typeof profile === 'object' && !Array.isArray(profile)
      ? { id: typeof profile.id === 'string' ? profile.id : undefined, version: typeof profile.version === 'number' ? profile.version : undefined }
      : null;
    return { agentId: row.agentId, archivedAt: row.agent.archivedAt, toolProfile, prompt: row.prompt, providerId: row.providerId, modelId: row.modelId };
  }

  async list(states: RunState[], limit: number) {
    assertBoundedLimit(limit, 100, '列表上限');
    const rows = await this.db().executionRun.findMany({
      where: { state: { in: states } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map(mapExecutionRun);
  }

  async recordProcess(input: { runId: string; bootId: string; pid: number | null; startedAt: string | null }) {
    await this.db().processRecord.upsert({
      where: { runId: input.runId },
      create: input,
      update: { bootId: input.bootId, pid: input.pid, startedAt: input.startedAt },
    });
  }

  async readProcess(runId: string) {
    return this.db().processRecord.findUnique({ where: { runId } });
  }

  async listOwned(input: { origin: 'admin'; actor: string; agentId?: string; before: { createdAt: Date; id: string } | null; limit: number }) {
    assertBoundedLimit(input.limit, 50, '列表上限');
    const rows = await this.db().executionRun.findMany({
      where: this.ownedWhere(input.agentId, input.before),
      include: { agentRevision: { include: { agent: { select: { name: true } } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit,
    });
    return rows.map((row) => ({
      ...mapExecutionRun(row),
      agentId: row.agentRevision?.agentId ?? null,
      agentName: row.agentRevision?.agent.name ?? null,
    }));
  }

  async markTest(id: string, input: { testCaseId: string; suiteVersion: number; configHash: string; assertion: { verdict: 'pass' | 'fail' | 'review'; reason: string } }) {
    await this.db().executionRun.update({ where: { id }, data: input });
  }

  async listTests(revisionId: string) {
    const rows = await this.db().executionRun.findMany({
      where: { agentRevisionId: revisionId, kind: 'test' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(mapExecutionRun);
  }

  async markRetention(id: string, input: { retainUntil: Date; diagnosticName: string }) {
    if (!/^[a-zA-Z0-9._-]{1,80}$/.test(input.diagnosticName) || input.diagnosticName.includes('..')) throw new Error('invalid-diagnostic');
    await this.db().executionRun.update({ where: { id }, data: input });
  }

  async listExpiredAdmin(now: Date) {
    return this.db().executionRun.findMany({
      where: { origin: 'admin', retainUntil: { lt: now } },
      select: { id: true, diagnosticName: true },
    });
  }

  async deleteExpiredAdmin(id: string, now: Date) {
    return this.transaction(async (tx) => {
      const row = await tx.executionRun.findUnique({ where: { id } });
      if (!row || row.origin !== 'admin' || !row.retainUntil || row.retainUntil >= now) return false;
      await tx.executionEvent.deleteMany({ where: { runId: id } });
      await tx.processRecord.deleteMany({ where: { runId: id } });
      await tx.executionQuotaHold.deleteMany({ where: { runId: id } });
      await tx.conversationLogResource.deleteMany({
        where: { OR: [
          { resourceType: 'execution-run', resourceKey: id },
          { resourceType: 'execution-event', parentKey: id },
        ] },
      });
      await tx.executionRun.delete({ where: { id } });
      return true;
    });
  }

  countOwned(agentId?: string) {
    return this.db().executionRun.count({ where: this.ownedWhere(agentId, null) });
  }

  private ownedWhere(agentId: string | undefined, before: { createdAt: Date; id: string } | null) {
    return {
      origin: 'admin' as const,
      actor: 'owner',
      ...(agentId ? { agentRevision: { is: { agentId } } } : {}),
      ...(before ? {
        OR: [
          { createdAt: { lt: before.createdAt } },
          { createdAt: before.createdAt, id: { lt: before.id } },
        ],
      } : {}),
    };
  }

  /** 同进程按 runId 串行化写入，消除 seq 唯一键竞态并降低 SQLite 写锁碰撞。 */
  async appendEvent(input: { runId: string; kind: 'text' | 'usage'; text?: string | null; tokensIn?: number | null; tokensOut?: number | null }) {
    return this.serializeByKey(input.runId, () => this.appendEventOnce(input));
  }

  private async appendEventOnce(input: { runId: string; kind: 'text' | 'usage'; text?: string | null; tokensIn?: number | null; tokensOut?: number | null }) {
    const maxAttempts = 12;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 5 * attempt + Math.floor(Math.random() * 15)));
      const last = await this.db().executionEvent.findFirst({ where: { runId: input.runId }, orderBy: { seq: 'desc' } });
      const seq = (last?.seq ?? 0) + 1;
      try {
        await this.transaction(async (tx) => {
          const event = await tx.executionEvent.create({
            data: {
              id: `${input.runId}:${seq}`, runId: input.runId, seq, kind: input.kind,
              text: input.text ?? null, tokensIn: input.tokensIn ?? null, tokensOut: input.tokensOut ?? null,
            },
          });
          const owner = await tx.conversationLogResource.findUnique({
            where: { resourceType_resourceKey: { resourceType: 'execution-run', resourceKey: input.runId } },
            select: { conversationId: true },
          });
          if (owner) {
            await registerLogResource(tx, {
              conversationId: owner.conversationId,
              resourceType: 'execution-event',
              resourceKey: event.id,
              parentKey: input.runId,
              resourceCreatedAt: event.createdAt,
            }, { allowActiveRunDrain: true });
          }
        });
        return seq;
      } catch (error) {
        if (!isRetryableEventWriteError(error) || attempt === maxAttempts - 1) throw error;
      }
    }
    throw new Error(`appendEvent: seq 冲突重试耗尽（runId=${input.runId}）`);
  }

  async listEvents(runId: string, after: number, limit: number) {
    assertBoundedLimit(limit, 100, '事件上限');
    const rows = await this.db().executionEvent.findMany({
      where: { runId, seq: { gt: after } },
      orderBy: { seq: 'asc' },
      take: limit,
    });
    return rows.map((row) => ({
      seq: row.seq,
      kind: row.kind === 'usage' ? 'usage' as const : 'text' as const,
      text: row.text,
      tokensIn: row.tokensIn,
      tokensOut: row.tokensOut,
      createdAt: row.createdAt,
    }));
  }

  async listRecoverable() {
    const rows = await this.db().executionRun.findMany({
      where: { state: { in: ['CLAIMED', 'RUNNING', 'STOPPING', 'UNKNOWN'] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapExecutionRun);
  }
}
