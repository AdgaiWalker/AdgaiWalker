import type { AgentExecutionRepositoryPort } from './agent-execution.repository';

export const OPERATIONS_JOURNAL = Symbol('OPERATIONS_JOURNAL');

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
  client: object;
  runs: AgentExecutionRepositoryPort;
  grants: import('./authorization.repository').AuthorizationRepositoryPort;
  releases: import('../adapters/prisma-content-release.repository').PrismaContentReleaseRepository;
  appendAudit(entry: AuditEntry): Promise<void>;
  ensureDeletionTombstone(id: string, conversationId: string): Promise<{
    tombstone: import('../adapters/prisma-log-resource.repository').DeletionTombstoneRecord;
    created: boolean;
  }>;
}
export interface OperationsJournalPort {
  transaction<T>(work: (transaction: OperationsTransaction) => Promise<T>): Promise<T>;
}
