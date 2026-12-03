import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaConversationDeletionRepository } from '../adapters/prisma-conversation-deletion.repository';
import { stubPrisma } from '../test-support/kernel-test-harness';

const runId = `v19-expired-run-${randomUUID().replaceAll('-', '')}`;
const runResourceId = `${runId}-run-resource`;
let db: PrismaClient;
let repository: PrismaConversationDeletionRepository;

beforeAll(async () => {
  db = new PrismaClient();
  repository = new PrismaConversationDeletionRepository(stubPrisma(db));
  await db.assistantRun.create({
    data: {
      id: runId,
      sessionId: `${runId}-session`,
      question: 'expired question',
      answer: 'expired private output',
      citations: '[]',
      aiUsedFlag: true,
      elapsedMs: 12,
      source: 'assistant-panel',
    },
  });
  await db.conversationLogResource.create({
    data: { id: runResourceId, conversationId: null, resourceType: 'assistant-run', resourceKey: runId },
  });
}, 30_000);

afterAll(async () => {
  await db?.conversationLogResource.deleteMany({ where: { id: runResourceId } });
  await db?.assistantRun.deleteMany({ where: { id: runId } });
  await db?.$disconnect();
});

describe('PrismaConversationDeletionRepository global expiry cleanup', () => {
  it('removes a registered expired ownerless assistant-run row and its log resource record', async () => {
    await repository.deleteDatabaseResource({
      id: runResourceId,
      conversationId: null,
      resourceType: 'assistant-run',
      resourceKey: runId,
      agentRevisionId: null,
      parentKey: null,
      resourceCreatedAt: new Date(0),
      registeredAt: new Date(0),
    });

    expect(await db.assistantRun.findUnique({ where: { id: runId } })).toBeNull();
    expect(await db.conversationLogResource.count({ where: { id: runResourceId } })).toBe(0);
  });
});
