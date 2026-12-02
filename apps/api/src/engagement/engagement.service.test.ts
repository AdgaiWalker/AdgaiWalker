import { describe, expect, it } from 'vitest';
import { EngagementService } from './engagement.service';
import type { PrismaAdapter } from '../adapters/prisma.adapter';
import type { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { storageUnavailable } from '../common/http-error';

describe('EngagementService', () => {
  const noopEvents = { record: async () => {} } as unknown as PrismaFeatureEventAdapter;

  it('incrementLike 走 Prisma 并返回真实计数', async () => {
    let count = 0;
    const client = {
      likeCounter: {
        findUnique: async () => ({ count }),
        upsert: async () => ({ count: (count += 1) }),
      },
    };
    const prisma = {
      requireClient: () => client,
      getClient: () => client,
      isWritable: () => true,
    } as unknown as PrismaAdapter;
    const svc = new EngagementService(prisma, noopEvents);
    await expect(svc.incrementLike('/posts/hello')).resolves.toEqual({ path: '/posts/hello', count: 1 });
    await expect(svc.incrementLike('/posts/hello')).resolves.toEqual({ path: '/posts/hello', count: 2 });
  });

  it('无存储时点赞失败 storage-unavailable', async () => {
    const prisma = {
      requireClient: () => { throw storageUnavailable(); },
      getClient: () => null,
      isWritable: () => false,
    } as unknown as PrismaAdapter;
    const svc = new EngagementService(prisma, noopEvents);
    await expect(svc.incrementLike('/posts/x')).rejects.toSatisfy(
      (e: { getResponse?: () => { code?: string } }) => e.getResponse?.()?.code === 'storage-unavailable',
    );
  });

  it('校验合法文章反馈并截断超长留言，拒绝非法 signal', async () => {
    let saved = null as { note?: string | null } | null;
    const client = {
      contentFeedback: {
        create: async ({ data }: { data: { id: string; contentId: string; signal: string; note: string | null; source: string } }) => {
          saved = data;
          return data;
        },
      },
    };
    const prisma = {
      requireClient: () => client,
      getClient: () => client,
      isWritable: () => true,
    } as unknown as PrismaAdapter;
    const svc = new EngagementService(prisma, noopEvents);

    await expect(svc.submitFeedback({ contentId: '', signal: 'useful' })).rejects.toSatisfy(
      (e: { getResponse?: () => { message?: string } }) => e.getResponse?.()?.message === 'invalid-content-id',
    );
    await expect(svc.submitFeedback({ contentId: 'post-1', signal: 'invalid' })).rejects.toSatisfy(
      (e: { getResponse?: () => { message?: string } }) => e.getResponse?.()?.message === 'invalid-signal',
    );

    const res = await svc.submitFeedback({
      contentId: 'dora-gear',
      signal: 'outdated',
      note: 'x'.repeat(600),
      source: 'post-detail',
    });
    expect(res.contentId).toBe('dora-gear');
    expect(res.signal).toBe('outdated');
    expect(saved?.note?.length).toBe(500);
  });
});
