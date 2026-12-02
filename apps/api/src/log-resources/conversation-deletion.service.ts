import { HttpStatus, Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ApiError } from '../common/http-error';
import { newId } from '../common/ids';
import { PrismaConversationDeletionRepository } from '../adapters/prisma-conversation-deletion.repository';
import { FsLogResourceCleaner } from '../adapters/fs-log-resource.cleaner';
import { FsDeletionManifestStore } from '../adapters/fs-deletion-manifest.store';
import {
  type DeletionTombstoneRecord,
  PrismaLogResourceRepository,
  type LogResourceRecord,
} from '../adapters/prisma-log-resource.repository';
import { type OperationsJournalPort, OPERATIONS_JOURNAL } from '../ports/operations-journal.port';
import { LogResourceService } from './log-resource.service';
import { PublicAssistantService } from '../assistant/public-assistant.service';

const RESUME_INTERVAL_MS = 30_000;
export const FILE_RESOURCE_TYPES = new Set(['native-session', 'native-fork', 'trace', 'assistant-event-spool', 'export']);
const RESOURCE_ORDER: Record<string, number> = {
  export: -1,
  'native-fork': 0,
  'native-session': 1,
  trace: 2,
  'assistant-event-spool': 3,
  event: 4,
  message: 5,
  'assistant-run': 6,
  'execution-event': 7,
  'execution-run': 8,
  'daily-aggregate': 9,
};

export type DeletionTaskView = Pick<DeletionTombstoneRecord,
  'id' | 'conversationId' | 'state' | 'attempts' | 'lastErrorCode' | 'requestedAt' | 'updatedAt' | 'completedAt'>;

@Injectable()
export class ConversationDeletionService implements OnModuleInit, OnModuleDestroy {
  private readonly inFlight = new Map<string, Promise<DeletionTaskView>>();
  private resumeTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(OPERATIONS_JOURNAL) private readonly journal: OperationsJournalPort,
    @Inject(PrismaLogResourceRepository) private readonly resources: PrismaLogResourceRepository,
    @Inject(PrismaConversationDeletionRepository) private readonly deletionRepository: PrismaConversationDeletionRepository,
    @Inject(LogResourceService) private readonly logResources: LogResourceService,
    @Inject(FsLogResourceCleaner) private readonly fileCleaner: FsLogResourceCleaner,
    @Inject(FsDeletionManifestStore) private readonly manifest: FsDeletionManifestStore,
    @Optional() @Inject(PublicAssistantService) private readonly publicAssistant?: PublicAssistantService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.WALKER_STARTUP_RECONCILIATION !== '1') await this.resumePending();
    this.resumeTimer = setInterval(() => { void this.resumePending(); }, RESUME_INTERVAL_MS);
    this.resumeTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.resumeTimer) clearInterval(this.resumeTimer);
  }

  async requestDelete(conversationId: string, actor = 'owner'): Promise<DeletionTaskView> {
    let tombstone = await this.resources.tombstoneForConversation(conversationId);
    if (!tombstone) {
      const conversation = await this.deletionRepository.conversation(conversationId);
      if (!conversation) throw new ApiError('conversation-not-found', HttpStatus.NOT_FOUND, '找不到这个会话');
      try {
        tombstone = await this.journal.transaction(async (tx) => {
          const ensured = await tx.ensureDeletionTombstone(newId(), conversationId);
          if (ensured.created) {
            await tx.appendAudit({
              id: newId(), actor, action: 'conversation-delete-requested',
              targetType: 'conversation', targetId: conversationId, outcome: 'pending',
            });
          }
          return ensured.tombstone;
        });
      } catch (error) {
        // A concurrent DELETE may have committed the unique tombstone first.
        tombstone = await this.resources.tombstoneForConversation(conversationId).catch(() => null);
        if (!tombstone) throw error;
      }
    }
    if (tombstone.state === 'completed') return this.view(tombstone);
    return this.process(tombstone.id);
  }

  async taskStatus(id: string): Promise<DeletionTaskView> {
    const tombstone = await this.resources.tombstone(id);
    if (!tombstone) throw new ApiError('deletion-task-not-found', HttpStatus.NOT_FOUND, '找不到删除任务');
    return this.view(tombstone);
  }

  async resumePending(): Promise<void> {
    const pending = await this.resources.pendingTombstones(20).catch(() => []);
    for (const tombstone of pending) {
      await this.process(tombstone.id).catch(() => undefined);
    }

    /**
     * 迟到补写清扫（G02 失败点：补写与删除竞争）。
     *
     * `pendingTombstones` 只返回未完成态，所以**已完成的墓碑不会再被访问**——
     * 删除完成后若旧路径又写入资源登记，那条记录会永远残留，与「删除事实一致」相矛盾。
     *
     * 这里只清理**删除完成之后**才登记的资源（registeredAt > completedAt），
     * 不重跑整段删除、不回退墓碑终态、不触碰删除前存在的任何数据。
     */
    const lateWrites = await this.resources.lateWriteResources(50).catch(() => []);
    for (const { resource } of lateWrites) {
      await this.removeLateResource(resource).catch(() => undefined);
    }
  }

  /** 清除单条迟到补写资源：文件 + 数据库正文 + 资源登记，保持删除事实稳定。 */
  private async removeLateResource(resource: LogResourceRecord): Promise<void> {
    if (FILE_RESOURCE_TYPES.has(resource.resourceType)) await this.fileCleaner.remove(resource);
    await this.deletionRepository.deleteDatabaseResource(resource);
    await this.resources.deleteResourceRecord(resource.id);
  }

  private process(id: string): Promise<DeletionTaskView> {
    const current = this.inFlight.get(id);
    if (current) return current;
    const work = this.processOnce(id).finally(() => { this.inFlight.delete(id); });
    this.inFlight.set(id, work);
    return work;
  }

  private async processOnce(id: string): Promise<DeletionTaskView> {
    let tombstone = await this.resources.tombstone(id);
    if (!tombstone) throw new ApiError('deletion-task-not-found', HttpStatus.NOT_FOUND, '找不到删除任务');
    if (tombstone.state === 'completed') return this.view(tombstone);

    try {
      await this.manifest.record({
        tombstoneId: tombstone.id,
        conversationId: tombstone.conversationId,
        requestedAt: tombstone.requestedAt.toISOString(),
      });
    } catch {
      const blocked = await this.resources.updateTombstone({
        id, state: 'blocked', lastErrorCode: 'deletion-manifest-write-failed',
      });
      return this.view(blocked);
    }

    tombstone = await this.resources.updateTombstone({
      id, state: 'stopping', incrementAttempts: true, lastErrorCode: null,
    });
    try {
      const conversation = await this.deletionRepository.conversation(tombstone.conversationId);
      if (conversation) await this.stopRuns(conversation);

      await this.resources.updateTombstone({ id, state: 'deleting', lastErrorCode: null });
      const resources = (await this.logResources.resourcesForConversation(tombstone.conversationId))
        .sort((left, right) => (RESOURCE_ORDER[left.resourceType] ?? 100) - (RESOURCE_ORDER[right.resourceType] ?? 100));
      for (const resource of resources) {
        if (FILE_RESOURCE_TYPES.has(resource.resourceType)) await this.fileCleaner.remove(resource);
        await this.deletionRepository.deleteDatabaseResource(resource);
        await this.resources.deleteResourceRecord(resource.id);
      }

      const remaining = await this.logResources.resourcesForConversation(tombstone.conversationId);
      if (remaining.length > 0) throw new Error('conversation-resources-remain');
      await this.deletionRepository.finalizeConversation(tombstone.conversationId, id);
      return this.view((await this.resources.tombstone(id))!);
    } catch (error) {
      const lastErrorCode = deletionErrorCode(error);
      const blocked = await this.resources.updateTombstone({ id, state: 'blocked', lastErrorCode });
      return this.view(blocked);
    }
  }

  private async stopRuns(
    conversation: NonNullable<Awaited<ReturnType<PrismaConversationDeletionRepository['conversation']>>>,
  ): Promise<void> {
    this.publicAssistant?.abortConversation(conversation.anonId, conversation.placementKey, conversation.scopeSlug);
  }

  private view(tombstone: DeletionTombstoneRecord): DeletionTaskView {
    return {
      id: tombstone.id,
      conversationId: tombstone.conversationId,
      state: tombstone.state,
      attempts: tombstone.attempts,
      lastErrorCode: tombstone.lastErrorCode,
      requestedAt: tombstone.requestedAt,
      updatedAt: tombstone.updatedAt,
      completedAt: tombstone.completedAt,
    };
  }
}

function deletionErrorCode(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const known = [
    'runtime-stop-unconfirmed',
    'conversation-run-owner-conflict',
    'conversation-run-not-stopped',
    'conversation-resources-remain',
    'native-session-revision-missing',
    'native-session-revision-not-found',
    'resource-path-outside-root',
    'resource-path-symlink',
    'resource-root-not-directory',
    'conversation-deletion-pending',
    'export-resource-cleanup-not-implemented',
  ];
  return known.find((item) => code.includes(item)) ?? 'resource-cleanup-failed';
}
