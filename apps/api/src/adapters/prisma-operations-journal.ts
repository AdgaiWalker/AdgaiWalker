import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaAdapter } from './prisma.adapter';
import { PrismaContentChangeRepository } from './prisma-content-change.repository';
import { PrismaContentReleaseRepository } from './prisma-content-release.repository';
import type { DeletionTombstoneRecord } from './prisma-log-resource.repository';

export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  outcome: string;
  beforeHash?: string | null;
  afterHash?: string | null;
  requestId?: string | null;
}

/** 仅供本地数据库事务使用；消费者不得执行网络、文件或模型调用。 */
export interface OperationsTransaction {
  releases: PrismaContentReleaseRepository;
  changes: PrismaContentChangeRepository;
  appendAudit(entry: AuditEntry): Promise<void>;
  ensureDeletionTombstone(id: string, conversationId: string): Promise<{
    tombstone: DeletionTombstoneRecord;
    created: boolean;
  }>;
}

function transactionView(db: Prisma.TransactionClient): OperationsTransaction {
  return {
    releases: new PrismaContentReleaseRepository({ getClient: () => db }),
    changes: new PrismaContentChangeRepository({ getClient: () => db }),
    async appendAudit(entry) { await db.auditRecord.create({ data: entry }); },
    async ensureDeletionTombstone(id, conversationId) {
      const existing = await db.deletionTombstone.findUnique({ where: { conversationId } });
      if (existing) return { tombstone: existing, created: false };
      const tombstone = await db.deletionTombstone.create({ data: { id, conversationId } });
      return { tombstone, created: true };
    },
  };
}

@Injectable()
export class PrismaOperationsJournal {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}
  transaction<T>(work: (transaction: OperationsTransaction) => Promise<T>): Promise<T> {
    return this.prisma.requireClient().$transaction((tx) => work(transactionView(tx)));
  }
}
