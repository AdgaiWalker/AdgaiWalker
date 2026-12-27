import { HttpStatus } from '@nestjs/common';
import type { ContentSocialStats, SocialShareRecord } from '@walker/shared/content';
import { ApiError } from '../common/http-error';
import { newId } from '../common/crypto';
import type { PrismaAdapter,
} from '../adapters/prisma.adapter';

export async function recordContentSocialShare(
  deps: { ensureDoc: (slug: string) => Promise<unknown>; prisma?: PrismaAdapter },
  slug: string,
  payload: { channel?: string; angle?: string; note?: string; actor?: string },
): Promise<{ ok: boolean; record: SocialShareRecord; stats: ContentSocialStats }> {
  await deps.ensureDoc(slug);
  const client = deps.prisma?.getClient();
  if (!client) {
    throw new ApiError('database-unavailable', HttpStatus.SERVICE_UNAVAILABLE, '数据库连接不可用');
  }

  const id = newId();
  const createdAt = new Date();
  const channel = payload.channel || 'x';
  const angle = payload.angle || 'overview';
  const note = payload.note || null;
  const actor = payload.actor || 'admin';

  await client.auditRecord.create({
    data: {
      id,
      actor,
      action: 'content.social-share',
      targetType: 'content',
      targetId: slug,
      outcome: channel,
      beforeHash: angle,
      afterHash: note,
      requestId: newId(),
      createdAt,
    },
  });

  const stats = await getContentSocialStats(deps.prisma, slug);
  const record: SocialShareRecord = {
    id,
    slug,
    channel,
    angle,
    note,
    createdAt: createdAt.toISOString(),
  };

  return { ok: true, record, stats };
}

async function getContentSocialStats(
  prisma: PrismaAdapter | undefined,
  slug: string,
): Promise<ContentSocialStats> {
  const client = prisma?.getClient();
  if (!client) {
    return { slug, shareCount: 0, lastSharedAt: null, records: [] };
  }

  const where = {
    targetType: 'content',
    targetId: slug,
    action: 'content.social-share',
  };
  const [shareCount, rows] = await Promise.all([
    client.auditRecord.count({ where }),
    client.auditRecord.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
  ]);

  const records: SocialShareRecord[] = rows.map((r) => ({
    id: r.id,
    slug: r.targetId,
    channel: r.outcome,
    angle: r.beforeHash,
    note: r.afterHash,
    createdAt: r.createdAt.toISOString(),
  }));

  return {
    slug,
    shareCount,
    lastSharedAt: records[0]?.createdAt ?? null,
    records,
  };
}
