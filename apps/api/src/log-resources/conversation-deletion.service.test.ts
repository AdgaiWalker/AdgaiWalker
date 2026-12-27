import { describe, expect, it, vi } from 'vitest';
import type { PrismaOperationsJournal } from '../adapters/prisma-operations-journal';
import type { PrismaLogResourceRepository, LogResourceRecord, DeletionTombstoneRecord } from '../adapters/prisma-log-resource.repository';
import type { PrismaConversationDeletionRepository } from '../adapters/prisma-conversation-deletion.repository';
import type { FsLogResourceCleaner } from '../adapters/fs-log-resource.cleaner';
import { LogResourceService } from './log-resource.service';
import { ConversationDeletionService } from './conversation-deletion.service';
import type { FsDeletionManifestStore } from '../adapters/fs-deletion-manifest.store';
import type { ConversationAbortPort } from '../ports/conversation-abort.port';

const now = new Date('2026-09-25T00:00:00.000Z');
const conversation = { id: 'conversation-1', anonId: 'anon-hash', placementKey: 'post-detail', scopeSlug: 'post-a' };
const initialResources: LogResourceRecord[] = [
  { id: 'message-resource', conversationId: conversation.id, resourceType: 'message', resourceKey: 'message-1', agentRevisionId: null, parentKey: 'turn-1', resourceCreatedAt: now, registeredAt: now },
  { id: 'native-resource', conversationId: conversation.id, resourceType: 'native-session', resourceKey: 'sdk-session-1', agentRevisionId: 'default-wiki-assistant', parentKey: null, resourceCreatedAt: now, registeredAt: now },
];

function createService(options: { failFirstCleanup?: boolean; auditFailure?: boolean; initialState?: string; manifestFailure?: boolean } = {}) {
  const order: string[] = [];
  let tombstone: DeletionTombstoneRecord | null = options.initialState ? {
    id: 'existing-tombstone', conversationId: conversation.id, state: options.initialState, attempts: 1,
    lastErrorCode: null, requestedAt: now, updatedAt: now, completedAt: null,
  } : null;
  let resources = [...initialResources];
  let failCleanup = options.failFirstCleanup ?? false;
  const resourceRepository = {
    register: vi.fn(async () => {}),
    forConversation: vi.fn(async () => resources),
    expired: vi.fn(async () => []),
    getPolicy: vi.fn(async () => ({ detailRetentionDays: 90, aggregateRetentionDays: 365, updatedAt: now })),
    updatePolicy: vi.fn(async () => ({ detailRetentionDays: 90, aggregateRetentionDays: 365, updatedAt: now })),
    hasDeletionTombstone: vi.fn(async () => tombstone !== null),
    tombstoneForConversation: vi.fn(async () => tombstone),
    tombstone: vi.fn(async () => tombstone),
    pendingTombstones: vi.fn(async () => tombstone && tombstone.state !== 'completed' && tombstone.state !== 'blocked' ? [tombstone] : []),
    lateWriteResources: vi.fn(async () => []),
    updateTombstone: vi.fn(async (input: { state: string; incrementAttempts?: boolean; lastErrorCode?: string | null; completedAt?: Date | null }) => {
      tombstone = { ...tombstone!, state: input.state, attempts: tombstone!.attempts + (input.incrementAttempts ? 1 : 0), lastErrorCode: input.lastErrorCode ?? null, completedAt: input.completedAt ?? tombstone!.completedAt, updatedAt: now };
      return tombstone;
    }),
    deleteResourceRecord: vi.fn(async (id: string) => { resources = resources.filter((resource) => resource.id !== id); }),
  } as unknown as PrismaLogResourceRepository;
  const logs = new LogResourceService(resourceRepository);
  const deletionRepository = {
    conversation: vi.fn(async () => conversation),
    deleteDatabaseResource: vi.fn(async (resource: LogResourceRecord) => {
      order.push(`db:${resource.resourceType}`);
    }),
    finalizeConversationAtomic: vi.fn(async () => {
      order.push('finalize');
      resources = [];
      tombstone = { ...tombstone!, state: 'completed', completedAt: now, updatedAt: now };
    }),
  } as unknown as PrismaConversationDeletionRepository;
  const fileCleaner = {
    remove: vi.fn(async (resource: LogResourceRecord) => {
      order.push(`file:${resource.resourceType}`);
      if (failCleanup) { failCleanup = false; throw new Error('/private/path cleanup failed'); }
    }),
  } as unknown as FsLogResourceCleaner;
  const journal = {
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      let pending = tombstone;
      const result = await work({
        ensureDeletionTombstone: vi.fn(async (id: string, conversationId: string) => {
          order.push('tombstone');
          if (!pending) pending = { id, conversationId, state: 'pending', attempts: 0, lastErrorCode: null, requestedAt: now, updatedAt: now, completedAt: null };
          return { tombstone: pending, created: pending.id === id };
        }),
        appendAudit: vi.fn(async () => {
          order.push('audit');
          if (options.auditFailure) throw new Error('audit unavailable');
        }),
      });
      tombstone = pending;
      return result;
    }),
  };
  const publicAssistant = {
    abortConversation: vi.fn(() => { order.push('stop'); }),
  } satisfies ConversationAbortPort;
  const manifest = {
    record: vi.fn(async () => {
      order.push('manifest');
      if (options.manifestFailure) throw new Error('manifest unavailable');
    }),
    recordMany: vi.fn(async () => {}),
    entries: vi.fn(async () => []),
  } as unknown as FsDeletionManifestStore;
  const service = new ConversationDeletionService(
    journal as unknown as PrismaOperationsJournal,
    resourceRepository,
    deletionRepository,
    logs,
    fileCleaner,
    manifest,
    publicAssistant,
  );
  return { service, order, resourceRepository, deletionRepository, fileCleaner, publicAssistant, journal, manifest, getTombstone: () => tombstone };
}

describe('ConversationDeletionService', () => {
  it('writes the audit+tombstone before stopping, cleans files, and finalizes atomically', async () => {
    const h = createService();
    const task = await h.service.requestDelete(conversation.id, 'owner');

    expect(h.order[0]).toBe('tombstone');
    expect(h.order[1]).toBe('audit');
    expect(h.order.indexOf('manifest')).toBeLessThan(h.order.indexOf('stop'));
    expect(h.order.indexOf('stop')).toBeLessThan(h.order.indexOf('file:native-session'));
    expect(h.order.indexOf('file:native-session')).toBeLessThan(h.order.indexOf('finalize'));
    expect(h.publicAssistant.abortConversation).toHaveBeenCalledWith(conversation.anonId, conversation.placementKey, conversation.scopeSlug);
    expect(task.state).toBe('completed');
    expect(h.deletionRepository.finalizeConversationAtomic).toHaveBeenCalledWith(conversation.id, task.id);
  });

  it('keeps a tombstone and resumes a failed cleanup on a later DELETE retry', async () => {
    const h = createService({ failFirstCleanup: true });
    const blocked = await h.service.requestDelete(conversation.id, 'owner');
    expect(blocked.state).toBe('blocked');
    expect(h.getTombstone()?.lastErrorCode).toBe('resource-cleanup-failed');
    expect(h.deletionRepository.finalizeConversationAtomic).not.toHaveBeenCalled();

    const retried = await h.service.requestDelete(conversation.id, 'owner');
    expect(retried.state).toBe('completed');
    expect(h.journal.transaction).toHaveBeenCalledTimes(1);
    expect(h.deletionRepository.finalizeConversationAtomic).toHaveBeenCalledTimes(1);
  });

  it('resumes an interrupted legacy deleting tombstone after a service restart', async () => {
    const h = createService({ initialState: 'deleting' });
    await h.service.resumePending();
    expect(h.getTombstone()?.state).toBe('completed');
    expect(h.deletionRepository.finalizeConversationAtomic).toHaveBeenCalledWith(conversation.id, 'existing-tombstone');
  });

  it('refuses to start deletion when the durable audit cannot be committed', async () => {
    const h = createService({ auditFailure: true });
    await expect(h.service.requestDelete(conversation.id, 'owner')).rejects.toThrow(/audit unavailable/);
    expect(h.publicAssistant.abortConversation).not.toHaveBeenCalled();
    expect(h.deletionRepository.finalizeConversationAtomic).not.toHaveBeenCalled();
  });

  it('does not stop or erase data when the recovery manifest cannot be committed', async () => {
    const h = createService({ manifestFailure: true });

    const task = await h.service.requestDelete(conversation.id, 'owner');

    expect(task).toMatchObject({ state: 'blocked', lastErrorCode: 'deletion-manifest-write-failed' });
    expect(h.publicAssistant.abortConversation).not.toHaveBeenCalled();
    expect(h.deletionRepository.finalizeConversationAtomic).not.toHaveBeenCalled();
    expect(h.fileCleaner.remove).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent requestDelete calls via inFlight so cleanup and finalization run once', async () => {
    const h = createService();
    let releaseClean!: () => void;
    vi.mocked(h.fileCleaner.remove).mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseClean = resolve;
    }));

    const first = h.service.requestDelete(conversation.id, 'owner');
    await vi.waitFor(() => expect(h.fileCleaner.remove).toHaveBeenCalledTimes(1));
    const second = h.service.requestDelete(conversation.id, 'owner');
    releaseClean();

    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual(r2);
    expect(r1.state).toBe('completed');
    expect(h.manifest.record).toHaveBeenCalledTimes(1);
    expect(h.fileCleaner.remove).toHaveBeenCalledTimes(1);
    expect(h.deletionRepository.finalizeConversationAtomic).toHaveBeenCalledTimes(1);
  });

  it.each([
    'resource-path-symlink',
    'resource-path-outside-root',
    'native-session-revision-missing',
    'resource-root-not-directory',
  ])('preserves exact cleaner errorCode (%s) as blocked and leaves SQLite rows intact', async (errorCode) => {
    const h = createService();
    vi.mocked(h.fileCleaner.remove).mockRejectedValueOnce(new Error(errorCode));

    const blocked = await h.service.requestDelete(conversation.id, 'owner');

    expect(blocked).toMatchObject({ state: 'blocked', lastErrorCode: errorCode });
    expect(h.deletionRepository.finalizeConversationAtomic).not.toHaveBeenCalled();
  });

  it('marks tombstone blocked (resource-cleanup-failed) when finalizeConversationAtomic fails', async () => {
    const h = createService();
    vi.mocked(h.deletionRepository.finalizeConversationAtomic).mockRejectedValueOnce(new Error('sqlite-busy'));

    const blocked = await h.service.requestDelete(conversation.id, 'owner');

    expect(blocked).toMatchObject({ state: 'blocked', lastErrorCode: 'resource-cleanup-failed' });
    expect(h.getTombstone()?.state).toBe('blocked');
  });
});
