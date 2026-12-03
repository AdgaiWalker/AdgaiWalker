import {
  describe,
  expect,
  it,
  vi } from 'vitest';
import { ActivityService } from './activity.service';
import type { ContentLedgerService } from '../content-ledger/content-ledger.service';
import type { ConversationQueryService } from '../log-resources/conversation-query.service';
import { stubPrisma } from '../test-support/kernel-test-harness';

function makeService(overrides?: {
  conversations?: Array<{
    conversationId: string;
    lastActivityAt: string;
    latestRunState: string | null;
    latestQuestion: string | null;
    turnCount: number;
    contentSlug: string | null;
  }>;
  clues?: Array<{ id: string; body: string; createdAt: Date }>;
  feedbacks?: Array<{ id: string; contentId: string; signal: string; note: string | null; source: string; createdAt: Date }>;
  searchMisses?: Array<{ id: string; query: string; createdAt: Date }>;
  feedbackActionable?: number;
  answersDegraded?: number;
  runsFailed?: number;
  workingAheadCount?: number;
}) {
  const convList = vi.fn().mockResolvedValue(overrides?.conversations ?? []);
  const conversations = { listRecent: convList } as unknown as ConversationQueryService;
  const ledger = {
    ledger: vi.fn().mockResolvedValue({
      publicationAvailable: true,
      items: Array.from({ length: overrides?.workingAheadCount ?? 0 }, (_, idx) => ({
        slug: `slug-${idx}`,
        publication: { publishedHash: 'pub', currentPublicHash: 'ahead', indexedHash: 'pub' },
      })),
    }),
  } as unknown as ContentLedgerService;

  const db = {
    clue: { findMany: vi.fn().mockResolvedValue(overrides?.clues ?? []) },
    contentFeedback: {
      findMany: vi.fn().mockResolvedValue(overrides?.feedbacks ?? []),
      count: vi.fn().mockResolvedValue(overrides?.feedbackActionable ?? 0),
    },
    searchMiss: {
      findMany: vi.fn().mockResolvedValue(overrides?.searchMisses ?? []),
    },
    assistantRun: {
      count: vi.fn().mockResolvedValue(overrides?.answersDegraded ?? 0),
    },
    conversationAttempt: {
      count: vi.fn().mockResolvedValue(overrides?.runsFailed ?? 0),
    },
  };
  const prisma = stubPrisma(db);
  const service = new ActivityService(conversations, ledger, prisma);
  return { service, db, convList, ledger };
}

describe('ActivityService（访客信号流与搜空词投影）', () => {
  it('将 visitor / feedback / search 三源按时间倒序归并，不再投影后台操作', async () => {
    const { service } = makeService({
      conversations: [
        {
          conversationId: 'c1',
          lastActivityAt: '2026-11-28T01:00:00.000Z',
          latestRunState: 'SUCCEEDED',
          latestQuestion: '怎么用双链？',
          turnCount: 2,
          contentSlug: 'wiki-guide',
        },
      ],
      feedbacks: [
        {
          id: 'f1',
          contentId: 'wiki-guide',
          signal: 'needs-more',
          note: '想要示例',
          source: 'post-detail',
          createdAt: new Date('2026-11-28T02:00:00.000Z'),
        },
      ],
      searchMisses: [
        {
          id: 's1',
          query: '  本地   部署  ',
          createdAt: new Date('2026-11-28T03:00:00.000Z'),
        },
      ],
    });

    const page = await service.page({ kinds: [], before: null, limit: 20 });
    expect(page.events.map((e) => e.key)).toEqual(['search:s1', 'feedback:f1', 'visitor:c1']);
    expect(page.events[0]).toEqual({
      key: 'search:s1',
      ts: '2026-11-28T03:00:00.000Z',
      kind: 'search',
      severity: 'warn',
      title: '搜索无结果：「本地 部署」',
      detail: '站内搜索 0 命中',
      provenance: { kind: 'search', id: 's1', ref: '  本地   部署  ' },
    });
  });

  it('按类型筛选 search 时只拉取 searchMiss', async () => {
    const { service, db, convList } = makeService({
      searchMisses: [{ id: 's2', query: 'AI 原则', createdAt: new Date('2026-11-28T04:00:00.000Z') }],
    });
    const page = await service.page({ kinds: ['search'], before: null, limit: 10 });
    expect(page.events).toHaveLength(1);
    expect(convList).not.toHaveBeenCalled();
    expect(db.contentFeedback.findMany).not.toHaveBeenCalled();
    expect(db.searchMiss.findMany).toHaveBeenCalledWith({
      take: 30,
      orderBy: { createdAt: 'desc' },
      select: { id: true, query: true, createdAt: true },
    });
  });

  it('searchMiss 查询异常或无数据库时静默降级为空数组', async () => {
    const { service, db } = makeService();
    db.searchMiss.findMany.mockRejectedValueOnce(new Error('db-down'));
    const page = await service.page({ kinds: ['search'], before: null, limit: 10 });
    expect(page.events).toEqual([]);
  });

  it('counts 汇总待跟进反馈、失败/降级回答与未发布改动', async () => {
    const { service } = makeService({
      feedbackActionable: 4,
      answersDegraded: 1,
      runsFailed: 2,
      workingAheadCount: 3,
    });
    await expect(service.counts()).resolves.toEqual({
      feedbackActionable: 4,
      answersDegraded: 1,
      runsFailed: 2,
      releaseWorkingAhead: 3,
    });
  });

  it('counts 15 秒内复用 ledger 缓存并支持单飞合并，invalidateLedgerCache 后重新读取', async () => {
    const { service, ledger } = makeService({ workingAheadCount: 2 });
    const [a, b] = await Promise.all([service.counts(), service.counts()]);
    expect(a.releaseWorkingAhead).toBe(2);
    expect(b.releaseWorkingAhead).toBe(2);
    expect(ledger.ledger).toHaveBeenCalledTimes(1);

    await service.counts();
    expect(ledger.ledger).toHaveBeenCalledTimes(1);

    service.invalidateLedgerCache();
    await service.counts();
    expect(ledger.ledger).toHaveBeenCalledTimes(2);
  });
});
