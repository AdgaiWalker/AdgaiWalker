import {
  HttpStatus } from '@nestjs/common';
import type { AllContentSocialStats,
  ContentSocialStats,
  SocialShareRecord } from '@walker/shared';
import { ApiError } from '../common/http-error';
import { newId } from '../common/ids';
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

export async function getContentSocialStats(
  prisma: PrismaAdapter | undefined,
  slug: string,
): Promise<ContentSocialStats> {
  const client = prisma?.getClient();
  if (!client) {
    return { slug, shareCount: 0, lastSharedAt: null, records: [] };
  }

  const rows = await client.auditRecord.findMany({
    where: {
      targetType: 'content',
      targetId: slug,
      action: 'content.social-share',
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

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
    shareCount: records.length,
    lastSharedAt: records[0]?.createdAt ?? null,
    records,
  };
}

export async function getAllContentSocialStatsSummary(
  prisma: PrismaAdapter | undefined,
): Promise<AllContentSocialStats> {
  const client = prisma?.getClient();
  if (!client) {
    return {};
  }

  const rows = await client.auditRecord.findMany({
    where: {
      targetType: 'content',
      action: 'content.social-share',
    },
    select: {
      targetId: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  const result: AllContentSocialStats = {};
  for (const row of rows) {
    const slug = row.targetId;
    const iso = row.createdAt.toISOString();
    if (!result[slug]) {
      result[slug] = { shareCount: 1, lastSharedAt: iso };
    } else {
      result[slug].shareCount += 1;
    }
  }

  return result;
}
