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
      select: {
        id: true,
        anonId: true,
        placementKey: true,
        scopeSlug: true,
      },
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

  async finalizeConversation(conversationId: string, tombstoneId: string): Promise<void> {
    await this.db().$transaction(async (tx) => {
      const tombstone = await tx.deletionTombstone.findUnique({ where: { id: tombstoneId } });
      if (!tombstone || tombstone.conversationId !== conversationId) throw new Error('deletion-tombstone-not-found');
      if (await tx.conversationLogResource.count({ where: { conversationId } }) > 0) throw new Error('conversation-resources-remain');

      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: { id: true, anonId: true, turns: { select: { requestKey: true } } },
      });
      if (conversation) {
        const sdkSessions = await tx.conversationSdkSession.count({ where: { conversationId } });
        if (sdkSessions > 0) throw new Error('native-session-resource-remains');
        await tx.featureEvent.deleteMany({ where: { conversationId } });
        await tx.assistantRun.deleteMany({
          where: { anonIdHash: conversation.anonId, requestKey: { in: conversation.turns.map((turn) => turn.requestKey) } },
        });
        await tx.conversationMessage.deleteMany({ where: { turn: { conversationId } } });
        await tx.conversationAttempt.deleteMany({ where: { turn: { conversationId } } });
        await tx.conversationTurn.deleteMany({ where: { conversationId } });
        await tx.conversation.delete({ where: { id: conversationId } });
      }
      await tx.deletionTombstone.update({
        where: { id: tombstoneId },
        data: { state: 'completed', lastErrorCode: null, completedAt: new Date() },
      });
    });
  }
}
