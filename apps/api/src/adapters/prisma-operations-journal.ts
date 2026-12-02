import {
  PrismaAuthorizationRepository } from './prisma-authorization.repository';
import { Inject,
  Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { storageUnavailable } from '../common/http-error';
import { PrismaAdapter } from './prisma.adapter';
import type { OperationsJournalPort, OperationsTransaction } from '../ports/operations-journal.port';
import { PrismaAgentExecutionRepository } from './prisma-agent-execution.repository';
import { PrismaContentReleaseRepository } from './prisma-content-release.repository';

function transactionView(db: Prisma.TransactionClient): OperationsTransaction {
  return {
    client: db,
    runs: new PrismaAgentExecutionRepository({ getClient: () => db }),
    grants: new PrismaAuthorizationRepository({ getClient: () => db }),
    releases: new PrismaContentReleaseRepository({ getClient: () => db }),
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
export class PrismaOperationsJournal implements OperationsJournalPort {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}
  transaction<T>(work: (transaction: OperationsTransaction) => Promise<T>): Promise<T> {
    const db = this.prisma.getClient();
    if (!db) throw storageUnavailable();
    return db.$transaction((tx) => work(transactionView(tx)));
  }
}
