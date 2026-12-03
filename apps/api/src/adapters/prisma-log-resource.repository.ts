import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaAdapter } from './prisma.adapter';
import {
  LOG_RESOURCE_TYPES,
  registerLogResource,
  type LogResourceInput,
  type LogResourceType,
} from './log-resource.writer';

export { LOG_RESOURCE_TYPES, type LogResourceInput, type LogResourceType };

export type LogResourceRecord = {
  id: string;
  conversationId: string | null;
  resourceType: string;
  resourceKey: string;
  agentRevisionId: string | null;
  parentKey: string | null;
  resourceCreatedAt: Date;
  registeredAt: Date;
};

export type LogRetentionPolicy = {
  detailRetentionDays: number;
  aggregateRetentionDays: number;
  updatedAt: Date;
};

export type DeletionTombstoneState = 'pending' | 'stopping' | 'deleting' | 'blocked' | 'completed';

export type DeletionTombstoneRecord = {
  id: string;
  conversationId: string;
  state: string;
  attempts: number;
  lastErrorCode: string | null;
  requestedAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
};

@Injectable()
export class PrismaLogResourceRepository {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  private db() {
    return this.prisma.requireClient();
  }

  async register(input: LogResourceInput): Promise<void> {
    const { allowDuringDeletion, ...resource } = input;
    await this.db().$transaction((tx) => registerLogResource(tx, resource, {
      allowResourceDuringDeletion: allowDuringDeletion,
    }));
  }

  forConversation(conversationId: string): Promise<LogResourceRecord[]> {
    return this.db().conversationLogResource.findMany({
      where: { conversationId },
      orderBy: [{ resourceCreatedAt: 'asc' }, { id: 'asc' }],
    });
  }

  expired(input: { detailBefore: Date; aggregateBefore: Date; limit: number }): Promise<LogResourceRecord[]> {
    return this.db().conversationLogResource.findMany({
      where: {
        OR: [
          { resourceType: 'daily-aggregate', resourceCreatedAt: { lte: input.aggregateBefore } },
          { resourceType: { notIn: ['daily-aggregate', 'export'] }, resourceCreatedAt: { lte: input.detailBefore } },
        ],
      },
      orderBy: [{ resourceCreatedAt: 'asc' }, { id: 'asc' }],
      take: input.limit,
    });
  }

  async getPolicy(): Promise<LogRetentionPolicy> {
    const row = await this.db().logRetentionPolicy.findUnique({ where: { id: 'site' } });
    return row ?? { id: 'site', detailRetentionDays: 90, aggregateRetentionDays: 365, updatedAt: new Date(0) };
  }

  async updatePolicy(input: { detailRetentionDays: number; aggregateRetentionDays: number }): Promise<LogRetentionPolicy> {
    return this.db().logRetentionPolicy.upsert({
      where: { id: 'site' },
      create: { id: 'site', ...input },
      update: input,
    });
  }

  async hasDeletionTombstone(conversationId: string): Promise<boolean> {
    return Boolean(await this.db().deletionTombstone.findUnique({ where: { conversationId }, select: { id: true } }));
  }

  tombstoneForConversation(conversationId: string): Promise<DeletionTombstoneRecord | null> {
    return this.db().deletionTombstone.findUnique({ where: { conversationId } });
  }

  tombstone(id: string): Promise<DeletionTombstoneRecord | null> {
    return this.db().deletionTombstone.findUnique({ where: { id } });
  }

  pendingTombstones(limit: number): Promise<DeletionTombstoneRecord[]> {
    return this.db().deletionTombstone.findMany({
      where: { state: { in: ['pending', 'stopping', 'deleting'] } },
      orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      take: Math.min(Math.max(Math.floor(limit), 1), 100),
    });
  }

  /**
   * 已完成墓碑中仍有资源残留的（G02）：用关系过滤一次取回，避免全表扫描后逐条查。
   * 资源表按 conversationId 关联（该列本身不设外键，删除登记可独立保留）。
   */
  async lateWriteResources(
    limit: number,
  ): Promise<Array<{ tombstoneId: string; conversationId: string; resource: LogResourceRecord }>> {
    const bounded = Math.min(Math.max(Math.floor(limit), 1), 100);
    const rows = await this.db().$queryRaw<Array<{
      tombstoneId: string;
      tombstoneConversationId: string;
      id: string;
      conversationId: string | null;
      resourceType: string;
      resourceKey: string;
      agentRevisionId: string | null;
      parentKey: string | null;
      resourceCreatedAt: Date | number | string;
      registeredAt: Date | number | string;
    }>>(Prisma.sql`
      SELECT d."id" AS "tombstoneId",
             d."conversationId" AS "tombstoneConversationId",
             r."id",
             r."conversationId",
             r."resourceType",
             r."resourceKey",
             r."agentRevisionId",
             r."parentKey",
             r."resourceCreatedAt",
             r."registeredAt"
      FROM "ConversationLogResource" r
      INNER JOIN "DeletionTombstone" d ON d."conversationId" = r."conversationId"
      WHERE d."state" = 'completed'
        AND d."completedAt" IS NOT NULL
        AND r."registeredAt" > d."completedAt"
      ORDER BY r."registeredAt" ASC, r."id" ASC
      LIMIT ${bounded}
    `);
    return rows.map((row) => ({
      tombstoneId: row.tombstoneId,
      conversationId: row.tombstoneConversationId,
      resource: {
        id: row.id,
        conversationId: row.conversationId,
        resourceType: row.resourceType,
        resourceKey: row.resourceKey,
        agentRevisionId: row.agentRevisionId,
        parentKey: row.parentKey,
        resourceCreatedAt: row.resourceCreatedAt instanceof Date ? row.resourceCreatedAt : new Date(row.resourceCreatedAt),
        registeredAt: row.registeredAt instanceof Date ? row.registeredAt : new Date(row.registeredAt),
      },
    }));
  }

  updateTombstone(input: {
    id: string;
    state: DeletionTombstoneState;
    lastErrorCode?: string | null;
    incrementAttempts?: boolean;
    completedAt?: Date | null;
  }): Promise<DeletionTombstoneRecord> {
    return this.db().deletionTombstone.update({
      where: { id: input.id },
      data: {
        state: input.state,
        ...(input.lastErrorCode === undefined ? {} : { lastErrorCode: input.lastErrorCode }),
        ...(input.incrementAttempts ? { attempts: { increment: 1 } } : {}),
        ...(input.completedAt === undefined ? {} : { completedAt: input.completedAt }),
      },
    });
  }

  async deleteResourceRecord(id: string): Promise<void> {
    await this.db().conversationLogResource.deleteMany({ where: { id } });
  }
}
