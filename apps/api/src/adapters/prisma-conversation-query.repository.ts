import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  ConversationLogAgent,
  ConversationLogAttempt,
  ConversationLogDetail,
  ConversationLogListItem,
  ConversationLogMessage,
  ConversationLogPage,
  ConversationLogTurn,
} from '@walker/shared';
import { DEFAULT_WIKI_ASSISTANT } from '../assistant/public-assistant-completion';
import { PrismaAdapter } from './prisma.adapter';

export type ConversationQueryCursor = { updatedAt: Date; id: string };

export type ConversationQueryFilter = {
  limit: 50 | 100;
  retentionCutoff: Date;
  cursor: ConversationQueryCursor | null;
  from: Date | null;
  toExclusive: Date | null;
  contentSlug: string | null;
  placementKey: string | null;
  agentId: string | null;
  runState: string | null;
  keyword: string | null;
};

type RawConversationRow = {
  conversationId: string;
  placementKey: string;
  contentSlug: string;
  createdAt: Date | string;
  lastActivityAt: Date | string;
  turnCount: number | bigint;
  latestQuestion: string | null;
  latestDelivery: string | null;
  latestAttemptState: string | null;
};

type ParticipantRow = { conversationId: string; agentRevisionId: string };

function mapAttemptStateToRunState(state: string | null): string | null {
  switch (state) {
    case 'generated':
    case 'fallback':
      return 'SUCCEEDED';
    case 'failed':
      return 'FAILED';
    case 'cancelled':
      return 'CANCELLED';
    case 'pending':
      return 'RUNNING';
    default:
      return null;
  }
}

function mapRunStateFilterToAttemptStates(runState: string): string[] {
  switch (runState) {
    case 'SUCCEEDED':
      return ['generated', 'fallback'];
    case 'FAILED':
      return ['failed'];
    case 'CANCELLED':
      return ['cancelled'];
    case 'RUNNING':
    case 'QUEUED':
    case 'CLAIMED':
      return ['pending'];
    default:
      return [runState.toLowerCase()];
  }
}

function resolveParticipant(agentRevisionId: string): ConversationLogAgent | null {
  if (agentRevisionId === DEFAULT_WIKI_ASSISTANT.agentRevisionId) {
    return {
      agentId: DEFAULT_WIKI_ASSISTANT.agentRevisionId,
      agentName: DEFAULT_WIKI_ASSISTANT.name,
      revision: DEFAULT_WIKI_ASSISTANT.revision,
    };
  }
  return null;
}

@Injectable()
export class PrismaConversationQueryRepository {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  private db() {
    return this.prisma.requireClient();
  }

  async health(): Promise<void> {
    await this.db().$queryRaw(Prisma.sql`
      SELECT 1 FROM "Conversation" c
      WHERE NOT EXISTS (SELECT 1 FROM "DeletionTombstone" d WHERE d."conversationId" = c."id")
      LIMIT 1
    `);
  }

  async listRecent(limit: number, retentionCutoff: Date): Promise<Omit<ConversationLogListItem, 'participants'>[]> {
    const bounded = Math.min(Math.max(Math.floor(limit), 1), 100);
    const rows = await this.db().$queryRaw<RawConversationRow[]>(Prisma.sql`
      SELECT
        c."id" AS "conversationId",
        c."placementKey" AS "placementKey",
        c."scopeSlug" AS "contentSlug",
        c."createdAt" AS "createdAt",
        c."updatedAt" AS "lastActivityAt",
        (SELECT COUNT(*) FROM "ConversationTurn" t WHERE t."conversationId" = c."id") AS "turnCount",
        (SELECT m."body" FROM "ConversationMessage" m
          JOIN "ConversationTurn" t ON t."id" = m."turnId"
          WHERE t."conversationId" = c."id" AND m."role" = 'visitor'
          ORDER BY t."seq" DESC, m."createdAt" DESC, m."id" DESC LIMIT 1) AS "latestQuestion",
        (SELECT m."delivery" FROM "ConversationMessage" m
          JOIN "ConversationTurn" t ON t."id" = m."turnId"
          WHERE t."conversationId" = c."id" AND m."turnId" = (
            SELECT latest."id" FROM "ConversationTurn" latest
            WHERE latest."conversationId" = c."id" ORDER BY latest."seq" DESC LIMIT 1
          ) AND m."role" = 'assistant'
          ORDER BY t."seq" DESC, m."createdAt" DESC, m."id" DESC LIMIT 1) AS "latestDelivery",
        (SELECT a."state" FROM "ConversationAttempt" a
          JOIN "ConversationTurn" t ON t."id" = a."turnId"
          WHERE t."conversationId" = c."id" AND t."seq" = (
            SELECT MAX(latest."seq") FROM "ConversationTurn" latest WHERE latest."conversationId" = c."id"
          ) ORDER BY a."createdAt" DESC, a."id" DESC LIMIT 1) AS "latestAttemptState"
      FROM "Conversation" c
      WHERE NOT EXISTS (SELECT 1 FROM "DeletionTombstone" d WHERE d."conversationId" = c."id")
        AND c."createdAt" >= ${retentionCutoff}
      ORDER BY c."updatedAt" DESC, c."id" DESC
      LIMIT ${bounded}
    `);
    return rows.map((row) => ({
      conversationId: row.conversationId,
      placementKey: row.placementKey,
      contentSlug: row.contentSlug,
      createdAt: iso(row.createdAt),
      lastActivityAt: iso(row.lastActivityAt),
      turnCount: Number(row.turnCount),
      latestQuestion: row.latestQuestion,
      latestDelivery: row.latestDelivery as ConversationLogListItem['latestDelivery'],
      latestRunState: mapAttemptStateToRunState(row.latestAttemptState),
    }));
  }

  async list(input: ConversationQueryFilter): Promise<ConversationLogPage> {
    const where = this.listWhere(input);
    const rows = await this.db().$queryRaw<RawConversationRow[]>(Prisma.sql`
      SELECT
        c."id" AS "conversationId",
        c."placementKey" AS "placementKey",
        c."scopeSlug" AS "contentSlug",
        c."createdAt" AS "createdAt",
        c."updatedAt" AS "lastActivityAt",
        (SELECT COUNT(*) FROM "ConversationTurn" t WHERE t."conversationId" = c."id") AS "turnCount",
        (SELECT m."body" FROM "ConversationMessage" m
          JOIN "ConversationTurn" t ON t."id" = m."turnId"
          WHERE t."conversationId" = c."id" AND m."role" = 'visitor'
          ORDER BY t."seq" DESC, m."createdAt" DESC, m."id" DESC LIMIT 1) AS "latestQuestion",
        (SELECT m."delivery" FROM "ConversationMessage" m
          JOIN "ConversationTurn" t ON t."id" = m."turnId"
          WHERE t."conversationId" = c."id" AND m."turnId" = (
            SELECT latest."id" FROM "ConversationTurn" latest
            WHERE latest."conversationId" = c."id" ORDER BY latest."seq" DESC LIMIT 1
          ) AND m."role" = 'assistant'
          ORDER BY t."seq" DESC, m."createdAt" DESC, m."id" DESC LIMIT 1) AS "latestDelivery",
        (SELECT a."state" FROM "ConversationAttempt" a
          JOIN "ConversationTurn" t ON t."id" = a."turnId"
          WHERE t."conversationId" = c."id" AND t."seq" = (
            SELECT MAX(latest."seq") FROM "ConversationTurn" latest WHERE latest."conversationId" = c."id"
          ) ORDER BY a."createdAt" DESC, a."id" DESC LIMIT 1) AS "latestAttemptState"
      FROM "Conversation" c
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY c."updatedAt" DESC, c."id" DESC
      LIMIT ${input.limit + 1}
    `);
    const hasMore = rows.length > input.limit;
    const visible = rows.slice(0, input.limit);
    const ids = visible.map((row) => row.conversationId);
    const participants = await this.participants(ids);
    const items: ConversationLogListItem[] = visible.map((row) => ({
      conversationId: row.conversationId,
      placementKey: row.placementKey,
      contentSlug: row.contentSlug,
      createdAt: iso(row.createdAt),
      lastActivityAt: iso(row.lastActivityAt),
      turnCount: Number(row.turnCount),
      latestQuestion: row.latestQuestion,
      latestDelivery: row.latestDelivery as ConversationLogListItem['latestDelivery'],
      latestRunState: mapAttemptStateToRunState(row.latestAttemptState),
      participants: participants.get(row.conversationId) ?? [],
    }));
    const last = visible.at(-1);
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor({ updatedAt: iso(last.lastActivityAt), id: last.conversationId }) : null,
      limit: input.limit,
    };
  }

  async detail(conversationId: string, retentionCutoff: Date): Promise<ConversationLogDetail | null> {
    const db = this.db();
    return db.$transaction(async (tx) => {
      if (await tx.deletionTombstone.findUnique({ where: { conversationId }, select: { id: true } })) return null;
      const conversation = await tx.conversation.findFirst({
        where: { id: conversationId },
        include: {
          turns: {
            orderBy: [{ seq: 'asc' }, { id: 'asc' }],
            include: {
              messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
              attempts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
            },
          },
        },
      });
      if (!conversation) return null;
      if (conversation.createdAt < retentionCutoff) return null;

      const turnRequestKeys = conversation.turns.map((turn) => turn.requestKey);
      const resources = await tx.conversationLogResource.findMany({
        where: { conversationId, resourceType: 'assistant-run' },
        select: { resourceKey: true },
      });
      const assistantRunIds = resources.map((item) => item.resourceKey);
      const assistantRunOr: Prisma.AssistantRunWhereInput[] = [];
      if (assistantRunIds.length > 0) assistantRunOr.push({ id: { in: assistantRunIds }, anonIdHash: conversation.anonId });
      if (turnRequestKeys.length > 0) assistantRunOr.push({ anonIdHash: conversation.anonId, requestKey: { in: turnRequestKeys } });

      const [assistantRunRows, events] = await Promise.all([
        assistantRunOr.length > 0
          ? tx.assistantRun.findMany({ where: { OR: assistantRunOr } })
          : Promise.resolve([]),
        tx.featureEvent.findMany({ where: { conversationId }, orderBy: [{ at: 'asc' }, { id: 'asc' }] }),
      ]);

      const assistantRuns = new Map(assistantRunRows.map((run) => [run.requestKey ?? '', run]));
      const detailTurns: ConversationLogTurn[] = conversation.turns.map((turn) => {
        const assistantRun = assistantRuns.get(turn.requestKey);
        return {
          id: turn.id,
          seq: turn.seq,
          createdAt: turn.createdAt.toISOString(),
          messages: turn.messages.flatMap((message): ConversationLogMessage[] => {
            if (message.role !== 'visitor' && message.role !== 'assistant') return [];
            const msgRun = message.role === 'assistant' ? assistantRun : undefined;
            return [{
              id: message.id,
              role: message.role,
              body: message.body,
              delivery: message.delivery as ConversationLogMessage['delivery'],
              createdAt: message.createdAt.toISOString(),
              citations: msgRun ? parseCitations(msgRun.citations) : null,
              aiUsedFlag: msgRun?.aiUsedFlag ?? null,
              degradeReason: msgRun?.degradeReason ?? null,
            }];
          }),
          attempts: turn.attempts.map((attempt): ConversationLogAttempt => {
            const isDefault = attempt.agentRevisionId === DEFAULT_WIKI_ASSISTANT.agentRevisionId;
            return {
              id: attempt.id,
              state: attempt.state,
              createdAt: attempt.createdAt.toISOString(),
              agent: isDefault
                ? {
                    agentId: DEFAULT_WIKI_ASSISTANT.agentRevisionId,
                    agentName: DEFAULT_WIKI_ASSISTANT.name,
                    revision: DEFAULT_WIKI_ASSISTANT.revision,
                    revisionId: DEFAULT_WIKI_ASSISTANT.agentRevisionId,
                    modelId: 'default',
                  }
                : null,
              run: assistantRun
                ? {
                    id: assistantRun.id,
                    state: mapAttemptStateToRunState(attempt.state) ?? 'SUCCEEDED',
                    kind: 'chat',
                    createdAt: assistantRun.createdAt.toISOString(),
                    stopReason: assistantRun.degradeReason,
                    tokensIn: assistantRun.tokensIn,
                    tokensOut: assistantRun.tokensOut,
                    elapsedMs: assistantRun.elapsedMs,
                    events: [],
                  }
                : null,
            };
          }),
        };
      });

      const result: ConversationLogDetail = {
        conversationId: conversation.id,
        placementKey: conversation.placementKey,
        contentSlug: conversation.scopeSlug,
        createdAt: conversation.createdAt.toISOString(),
        lastActivityAt: conversation.updatedAt.toISOString(),
        turns: detailTurns,
        interactions: events.map((event) => ({
          id: event.id,
          at: event.at.toISOString(),
          featureKey: event.featureKey,
          event: event.event,
          failCode: event.failCode,
          props: isRecord(event.props) ? event.props : null,
        })),
      };
      if (await tx.deletionTombstone.findUnique({ where: { conversationId }, select: { id: true } })) return null;
      return result;
    });
  }

  private listWhere(input: ConversationQueryFilter): Prisma.Sql[] {
    const where: Prisma.Sql[] = [Prisma.sql`
      NOT EXISTS (SELECT 1 FROM "DeletionTombstone" d WHERE d."conversationId" = c."id")
      AND c."createdAt" >= ${input.retentionCutoff}
    `];
    if (input.from) where.push(Prisma.sql`c."updatedAt" >= ${input.from}`);
    if (input.toExclusive) where.push(Prisma.sql`c."updatedAt" < ${input.toExclusive}`);
    if (input.contentSlug) where.push(Prisma.sql`c."scopeSlug" = ${input.contentSlug}`);
    if (input.placementKey) where.push(Prisma.sql`c."placementKey" = ${input.placementKey}`);
    if (input.agentId) where.push(Prisma.sql`
      EXISTS (
        SELECT 1 FROM "ConversationTurn" t
        JOIN "ConversationAttempt" a ON a."turnId" = t."id"
        WHERE t."conversationId" = c."id" AND a."agentRevisionId" = ${input.agentId}
      )
    `);
    if (input.runState === 'NONE') where.push(Prisma.sql`
      NOT EXISTS (
        SELECT 1 FROM "ConversationTurn" t
        JOIN "ConversationAttempt" a ON a."turnId" = t."id"
        WHERE t."conversationId" = c."id"
      )
    `);
    else if (input.runState) {
      const attemptStates = mapRunStateFilterToAttemptStates(input.runState);
      where.push(Prisma.sql`
        EXISTS (
          SELECT 1 FROM "ConversationTurn" t
          JOIN "ConversationAttempt" a ON a."turnId" = t."id"
          WHERE t."conversationId" = c."id" AND a."state" IN (${Prisma.join(attemptStates)})
        )
      `);
    }
    if (input.keyword) {
      const pattern = `%${input.keyword.replace(/[\\%_]/g, '\\$&')}%`;
      where.push(Prisma.sql`
        EXISTS (
          SELECT 1 FROM "ConversationTurn" t
          JOIN "ConversationMessage" m ON m."turnId" = t."id"
          WHERE t."conversationId" = c."id" AND LOWER(m."body") LIKE LOWER(${pattern}) ESCAPE '\\'
        )
      `);
    }
    if (input.cursor) where.push(Prisma.sql`
      (c."updatedAt" < ${input.cursor.updatedAt}
        OR (c."updatedAt" = ${input.cursor.updatedAt} AND c."id" < ${input.cursor.id}))
    `);
    return where;
  }

  private async participants(conversationIds: string[]): Promise<Map<string, ConversationLogAgent[]>> {
    const result = new Map<string, ConversationLogAgent[]>();
    if (conversationIds.length === 0) return result;
    const rows = await this.db().$queryRaw<ParticipantRow[]>(Prisma.sql`
      SELECT DISTINCT t."conversationId" AS "conversationId", attempt."agentRevisionId" AS "agentRevisionId"
      FROM "ConversationAttempt" attempt
      JOIN "ConversationTurn" t ON t."id" = attempt."turnId"
      WHERE t."conversationId" IN (${Prisma.join(conversationIds)})
      ORDER BY attempt."agentRevisionId" ASC
    `);
    for (const row of rows) {
      const participant = resolveParticipant(row.agentRevisionId);
      if (!participant) continue;
      const current = result.get(row.conversationId) ?? [];
      if (!current.some((item) => item.agentId === participant.agentId && item.revision === participant.revision)) {
        current.push(participant);
      }
      result.set(row.conversationId, current);
    }
    return result;
  }
}

function encodeCursor(value: { updatedAt: string; id: string }): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parseCitations(value: string): string[] | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((item) => {
      if (typeof item === 'string') return [item];
      if (isRecord(item) && typeof item.slug === 'string') return [item.slug];
      return [];
    });
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
