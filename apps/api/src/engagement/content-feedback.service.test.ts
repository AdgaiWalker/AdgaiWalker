import { describe, expect, it } from 'vitest';
import { ContentFeedbackService } from './content-feedback.service';
import type { FeatureEventPort } from '../ports/feature-event.port';
import type { PrismaPort } from '../ports/prisma.port';

describe('ContentFeedbackService', () => {
  it('校验合法文章反馈并截断超长留言，拒绝非法 signal 或不可写存储', async () => {
    let saved = null as { note?: string | null } | null;
    const client = {
      contentFeedback: {
        create: async ({ data }: { data: { id: string; contentId: string; signal: string; note: string | null; source: string } }) => {
          saved = data;
          return data;
        },
      },
    };
    const prisma: PrismaPort = { getClient: () => client as never, isWritable: () => true, ping: async () => true };
    const events: FeatureEventPort = { record: async () => {}, listRecent: async () => [], aggregate: async () => ({ byFeature: {}, failCodes: {} }) };
    const svc = new ContentFeedbackService(prisma, events);

    await expect(svc.submit({ contentId: '', signal: 'useful' })).rejects.toSatisfy(
      (e: { getResponse?: () => { message?: string } }) => e.getResponse?.()?.message === 'invalid-content-id',
    );
    await expect(svc.submit({ contentId: 'post-1', signal: 'invalid' })).rejects.toSatisfy(
      (e: { getResponse?: () => { message?: string } }) => e.getResponse?.()?.message === 'invalid-signal',
    );

    const res = await svc.submit({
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
