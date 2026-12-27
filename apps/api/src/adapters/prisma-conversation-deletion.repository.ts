import { Inject, Injectable } from '@nestjs/common';
import { PrismaAdapter } from './prisma.adapter';
import type { LogResourceRecord } from './prisma-log-resource.repository';

export type DeletionConversation = {
  id: string;
  anonId: string;
  placementKey: string;
  scopeSlug: string;
};

@Injectable()
export class PrismaConversationDeletionRepository {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  private db() {
    return this.prisma.requireClient();
  }

  async conversation(id: string): Promise<DeletionConversation | null> {
    return this.db().conversation.findUnique({
      where: { id },
      select: { id: true, anonId: true, placementKey: true, scopeSlug: true },
    });
  }

  async deleteDatabaseResource(resource: LogResourceRecord): Promise<void> {
    await this.db().$transaction(async (tx) => {
      const registered = await tx.conversationLogResource.findUnique({ where: { id: resource.id } });
      if (!registered) return;
      if (registered.conversationId !== resource.conversationId) throw new Error('log-resource-owner-conflict');
      const tombstone = registered.conversationId
        ? await tx.deletionTombstone.findUnique({ where: { conversationId: registered.conversationId }, select: { id: true } })
        : null;
      if (registered.conversationId && !tombstone) throw new Error('deletion-tombstone-required');
      const owner = registered.conversationId
        ? await tx.conversation.findUnique({ where: { id: registered.conversationId }, select: { id: true, anonId: true } })
        : null;

      switch (resource.resourceType) {
        case 'message':
          await tx.conversationMessage.deleteMany({
            where: { id: resource.resourceKey, turn: { conversationId: registered.conversationId ?? undefined } },
          });
          break;
        case 'event':
          await tx.featureEvent.deleteMany({ where: { id: resource.resourceKey } });
          break;
        case 'assistant-run':
          await tx.assistantRun.deleteMany({
            where: { id: resource.resourceKey, ...(owner ? { anonIdHash: owner.anonId } : {}) },
          });
          break;
        case 'native-session':
          await tx.conversationSdkSession.deleteMany({
            where: { conversationId: registered.conversationId ?? undefined, sdkSessionId: resource.resourceKey },
          });
          await tx.assistantSession.deleteMany({
            where: { sessionId: resource.resourceKey, ...(owner ? { anonId: owner.anonId } : {}) },
          });
          break;
        case 'assistant-event-spool':
        case 'daily-aggregate':
        case 'native-fork':
        case 'execution-event':
        case 'execution-run':
        case 'trace':
        case 'export':
          break;
        default:
          throw new Error('log-resource-type-unsupported');
      }

      await tx.conversationLogResource.deleteMany({ where: { id: resource.id } });
    });
  }

  async finalizeConversationAtomic(conversationId: string, tombstoneId: string): Promise<void> {
    await this.db().$transaction(async (tx) => {
      const tombstone = await tx.deletionTombstone.findUnique({ where: { id: tombstoneId } });
      if (!tombstone || tombstone.conversationId !== conversationId) throw new Error('deletion-tombstone-not-found');

      const [resources, conversation] = await Promise.all([
        tx.conversationLogResource.findMany({ where: { conversationId } }),
        tx.conversation.findUnique({
          where: { id: conversationId },
          select: {
            id: true,
            anonId: true,
            turns: { select: { requestKey: true } },
            sdkSessions: { select: { sdkSessionId: true } },
          },
        }),
      ]);

      const runIds = resources.filter((r) => r.resourceType === 'assistant-run').map((r) => r.resourceKey);
      const eventIds = resources.filter((r) => r.resourceType === 'event').map((r) => r.resourceKey);
      const sessionIds = [...new Set([
        ...resources.filter((r) => r.resourceType === 'native-session').map((r) => r.resourceKey),
        ...(conversation?.sdkSessions.map((s) => s.sdkSessionId) ?? []),
      ])];
      const requestKeys = conversation?.turns.map((turn) => turn.requestKey) ?? [];

      await tx.featureEvent.deleteMany({
        where: eventIds.length > 0 ? { OR: [{ conversationId }, { id: { in: eventIds } }] } : { conversationId },
      });
      if (runIds.length > 0 || requestKeys.length > 0) {
        const runConditions = [];
        if (runIds.length > 0) {
          runConditions.push(
            conversation ? { id: { in: runIds }, anonIdHash: conversation.anonId } : { id: { in: runIds } },
            ...(conversation ? [{ id: { in: runIds }, anonIdHash: null }] : []),
          );
        }
        if (conversation && requestKeys.length > 0) {
          runConditions.push({ anonIdHash: conversation.anonId, requestKey: { in: requestKeys } });
        }
        await tx.assistantRun.deleteMany({ where: { OR: runConditions } });
      }
      await tx.conversationMessage.deleteMany({ where: { turn: { conversationId } } });
      await tx.conversationAttempt.deleteMany({ where: { turn: { conversationId } } });
      await tx.conversationTurn.deleteMany({ where: { conversationId } });
      await tx.conversationSdkSession.deleteMany({ where: { conversationId } });
      if (sessionIds.length > 0) {
        await tx.assistantSession.deleteMany({
          where: { sessionId: { in: sessionIds }, ...(conversation ? { anonId: conversation.anonId } : {}) },
        });
      }
      await tx.conversationLogResource.deleteMany({ where: { conversationId } });
      if (conversation) {
        await tx.conversation.delete({ where: { id: conversationId } });
      }
      await tx.deletionTombstone.update({
        where: { id: tombstoneId },
        data: { state: 'completed', lastErrorCode: null, completedAt: new Date() },
      });
    });
  }
}
