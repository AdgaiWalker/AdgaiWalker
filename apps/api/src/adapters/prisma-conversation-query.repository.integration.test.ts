import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_WIKI_ASSISTANT } from '../assistant/public-assistant-completion';
import { PrismaConversationQueryRepository } from './prisma-conversation-query.repository';
import { stubPrisma } from '../test-support/kernel-test-harness';

const prefix = `v20-query-${randomUUID().replaceAll('-', '')}`;
const agentId = DEFAULT_WIKI_ASSISTANT.agentRevisionId;
const revisionId = DEFAULT_WIKI_ASSISTANT.agentRevisionId;
const visibleConversation = `${prefix}-visible`;
const deletedConversation = `${prefix}-deleted`;
const expiredConversation = `${prefix}-expired`;
const ownerHash = `${prefix}-owner`;
const pageConversations = Array.from({ length: 51 }, (_, index) => `${prefix}-page-${String(index).padStart(2, '0')}`);
const retentionCutoff = new Date('2026-06-27T00:00:00.000Z');
let db: PrismaClient;
let repository: PrismaConversationQueryRepository;

beforeAll(async () => {
  db = new PrismaClient();
  repository = new PrismaConversationQueryRepository(stubPrisma(db));
  await db.conversation.create({
    data: {
      id: visibleConversation,
      anonId: ownerHash,
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
      createdAt: new Date('2026-09-25T00:00:00.000Z'),
      updatedAt: new Date('2026-09-25T00:00:00.000Z'),
    },
  });
  const firstTurn = await db.conversationTurn.create({
    data: { id: `${prefix}-turn-zero`, conversationId: visibleConversation, seq: 1, requestKey: `${prefix}-request-zero` },
  });
  await db.conversationMessage.createMany({
    data: [
      { id: `${prefix}-visitor-zero`, turnId: firstTurn.id, role: 'visitor', body: '退款到账需要多久？', delivery: 'ack' },
      { id: `${prefix}-assistant-zero`, turnId: firstTurn.id, role: 'assistant', body: '一般需要三个工作日。', delivery: 'ack' },
    ],
  });
  await db.conversationAttempt.create({
    data: { id: `${prefix}-attempt-zero`, turnId: firstTurn.id, agentRevisionId: revisionId, runId: null, state: 'generated' },
  });
  await db.assistantRun.create({
    data: {
      id: `${prefix}-assistant-run-zero`,
      sessionId: `${prefix}-session`,
      question: '退款到账需要多久？',
      answer: '一般需要三个工作日。',
      citations: JSON.stringify([{ slug: 'post-a' }]),
      aiUsedFlag: true,
      elapsedMs: 123,
      anonIdHash: ownerHash,
      requestKey: firstTurn.requestKey,
      tokensIn: 0,
      tokensOut: 12,
    },
  });

  const secondTurn = await db.conversationTurn.create({
    data: { id: `${prefix}-turn-unknown`, conversationId: visibleConversation, seq: 2, requestKey: `${prefix}-request-unknown` },
  });
  await db.conversationMessage.create({
    data: { id: `${prefix}-visitor-unknown`, turnId: secondTurn.id, role: 'visitor', body: '那退款失败怎么办？', delivery: 'ack' },
  });
  await db.conversationMessage.create({
    data: { id: `${prefix}-assistant-unknown`, turnId: secondTurn.id, role: 'assistant', body: '第二轮最新回答正文', delivery: 'ack' },
  });
  await db.conversationAttempt.create({
    data: { id: `${prefix}-attempt-unknown`, turnId: secondTurn.id, agentRevisionId: revisionId, runId: null, state: 'failed' },
  });

  await db.conversation.create({
    data: { id: deletedConversation, anonId: `${ownerHash}-deleted`, placementKey: 'post-detail', scopeSlug: 'post-a' },
  });
  const deletedTurn = await db.conversationTurn.create({
    data: { id: `${prefix}-turn-deleted`, conversationId: deletedConversation, seq: 1, requestKey: `${prefix}-deleted-key` },
  });
  await db.conversationMessage.create({
    data: { id: `${prefix}-message-deleted`, turnId: deletedTurn.id, role: 'visitor', body: '此正文已申请删除', delivery: 'ack' },
  });
  await db.deletionTombstone.create({ data: { conversationId: deletedConversation, state: 'pending' } });
  await db.conversation.create({
    data: {
      id: expiredConversation,
      anonId: `${ownerHash}-expired`,
      placementKey: 'post-detail',
      scopeSlug: 'expired-post',
      createdAt: new Date('2026-06-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-25T00:00:00.000Z'),
    },
  });
  const expiredTurn = await db.conversationTurn.create({
    data: { id: `${prefix}-turn-expired`, conversationId: expiredConversation, seq: 1, requestKey: `${prefix}-expired-key` },
  });
  await db.conversationMessage.create({
    data: { id: `${prefix}-message-expired`, turnId: expiredTurn.id, role: 'visitor', body: '超期会话正文', delivery: 'ack' },
  });
  await db.conversation.createMany({
    data: pageConversations.map((id, index) => ({
      id,
      anonId: `${ownerHash}-${index}`,
      placementKey: 'post-detail',
      scopeSlug: 'pagination',
      createdAt: new Date(Date.UTC(2026, 8, 25, 0, 0, index)),
      updatedAt: new Date(Date.UTC(2026, 8, 25, 0, 0, index)),
    })),
  });
}, 30_000);

afterAll(async () => {
  const conversationIds = [visibleConversation, deletedConversation, expiredConversation, ...pageConversations];
  await db?.featureEvent.deleteMany({ where: { conversationId: { in: conversationIds } } });
  await db?.assistantRun.deleteMany({ where: { id: `${prefix}-assistant-run-zero` } });
  await db?.conversationLogResource.deleteMany({ where: { conversationId: { in: conversationIds } } });
  await db?.deletionTombstone.deleteMany({ where: { conversationId: deletedConversation } });
  await db?.conversation.deleteMany({ where: { id: { in: conversationIds } } });
  await db?.$disconnect();
});

describe('PrismaConversationQueryRepository', () => {
  it('lists recent conversations without running the participants join', async () => {
    const recentId = `${prefix}-recent-now`;
    const recentTurnId = `${prefix}-recent-turn`;
    try {
      await db.conversation.create({
        data: { id: recentId, anonId: `${ownerHash}-recent`, placementKey: 'post-detail', scopeSlug: 'recent-post' },
      });
      await db.conversationTurn.create({
        data: { id: recentTurnId, conversationId: recentId, seq: 1, requestKey: `${prefix}-recent-rk` },
      });
      await db.conversationMessage.create({
        data: { id: `${prefix}-recent-msg`, turnId: recentTurnId, role: 'visitor', body: '最新问题', delivery: 'ack' },
      });
      const items = await repository.listRecent(10, retentionCutoff);
      expect(items.find((item) => item.conversationId === recentId)).toMatchObject({
        conversationId: recentId,
        contentSlug: 'recent-post',
        turnCount: 1,
        latestQuestion: '最新问题',
      });
      expect(items.some((item) => item.conversationId === deletedConversation)).toBe(false);
      expect(items.some((item) => item.conversationId === expiredConversation)).toBe(false);
    } finally {
      await db.conversation.deleteMany({ where: { id: recentId } });
    }
  });

  it('filters by content, placement, Agent, date, run state, and keyword while excluding tombstones', async () => {
    const page = await repository.list({
      limit: 50,
      cursor: null,
      retentionCutoff,
      from: new Date('2026-09-25T00:00:00.000Z'),
      toExclusive: new Date('2026-09-26T00:00:00.000Z'),
      contentSlug: 'post-a',
      placementKey: 'post-detail',
      agentId,
      runState: 'FAILED',
      keyword: '退款到账',
    });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      conversationId: visibleConversation,
      contentSlug: 'post-a',
      placementKey: 'post-detail',
      turnCount: 2,
      latestQuestion: '那退款失败怎么办？',
      latestRunState: 'FAILED',
      participants: [{ agentId, agentName: DEFAULT_WIKI_ASSISTANT.name, revision: DEFAULT_WIKI_ASSISTANT.revision }],
    });
    expect(JSON.stringify(page)).not.toContain('第二轮最新回答正文');
    expect(JSON.stringify(page)).not.toContain('此正文已申请删除');
  });

  it('returns detail reading citations and usage from AssistantRun without querying retired ExecutionRun tables', async () => {
    const detail = await repository.detail(visibleConversation, retentionCutoff);
    expect(detail?.turns.flatMap((turn) => turn.attempts).map((attempt) => attempt.run?.tokensIn ?? null)).toEqual([0, null]);
    expect(detail?.turns[0]?.messages.find((message) => message.role === 'assistant')).toMatchObject({
      role: 'assistant',
      citations: ['post-a'],
      aiUsedFlag: true,
    });
  });

  it('uses a stable 50/100 cursor boundary and never pages past tombstoned conversations', async () => {
    const first = await repository.list({
      limit: 50, cursor: null, retentionCutoff, from: null, toExclusive: null, contentSlug: 'pagination',
      placementKey: null, agentId: null, runState: 'NONE', keyword: null,
    });
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    const decoded = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString('utf8')) as { updatedAt: string; id: string };
    const second = await repository.list({
      limit: 100, cursor: { updatedAt: new Date(decoded.updatedAt), id: decoded.id }, retentionCutoff, from: null, toExclusive: null,
      contentSlug: 'pagination', placementKey: null, agentId: null, runState: 'NONE', keyword: null,
    });
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map((item) => item.conversationId)).size).toBe(51);
  });

  it('returns no detail for a tombstoned conversation', async () => {
    await expect(repository.detail(deletedConversation, retentionCutoff)).resolves.toBeNull();
  });

  it('does not return details or list entries older than the current detail-retention cutoff', async () => {
    const page = await repository.list({
      limit: 50, cursor: null, retentionCutoff, from: null, toExclusive: null, contentSlug: 'expired-post',
      placementKey: null, agentId: null, runState: null, keyword: null,
    });
    expect(page.items).toEqual([]);
    expect(JSON.stringify(page)).not.toContain('超期会话正文');
    await expect(repository.detail(expiredConversation, retentionCutoff)).resolves.toBeNull();
  });
});
