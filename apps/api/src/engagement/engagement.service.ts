import { Inject, Injectable } from '@nestjs/common';
import { newId } from '../common/ids';
import { storageUnavailable, validationError } from '../common/http-error';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';

const SIGNALS = new Set(['useful', 'needs-more', 'outdated']);

function normalizeLikePath(path: string): string {
  const p = path.trim();
  if (!p.startsWith('/') || p.length < 2 || p.length > 200) {
    throw validationError('invalid-like-path');
  }
  return p;
}

@Injectable()
export class EngagementService {
  constructor(
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Inject(PrismaFeatureEventAdapter) private readonly events: PrismaFeatureEventAdapter,
  ) {}

  async getLikes(path: string) {
    const db = this.prisma.requireClient();
    const p = normalizeLikePath(path);
    const row = await db.likeCounter.findUnique({ where: { path: p } });
    return { path: p, count: row?.count ?? 0 };
  }

  async incrementLike(path: string) {
    const db = this.prisma.requireClient();
    const p = normalizeLikePath(path);
    const row = await db.likeCounter.upsert({
      where: { path: p },
      create: { path: p, count: 1 },
      update: { count: { increment: 1 } },
    });
    await this.events.record({
      id: newId(),
      featureKey: 'like.click',
      event: 'success',
      actorType: 'guest',
      props: { path: p, count: row.count },
    });
    return { path: p, count: row.count };
  }

  async submitFeedback(input: { contentId: string; signal: string; note?: string; source?: string }) {
    if (!this.prisma.isWritable()) throw storageUnavailable();
    const contentId = input.contentId?.trim();
    if (!contentId || contentId.length > 200) {
      throw validationError('invalid-content-id');
    }
    if (!SIGNALS.has(input.signal)) {
      throw validationError('invalid-signal');
    }
    const note = (input.note ?? '').trim().slice(0, 500) || null;
    const client = this.prisma.requireClient();
    const row = await client.contentFeedback.create({
      data: {
        id: newId(),
        contentId,
        signal: input.signal,
        note,
        source: input.source?.trim().slice(0, 100) || 'unknown',
      },
    });
    await this.events.record({
      id: newId(),
      featureKey: 'content.feedback',
      event: 'success',
      actorType: 'guest',
      props: { contentId, signal: input.signal },
    });
    return { id: row.id, contentId, signal: row.signal };
  }

  async recordSearchMiss(query: string | undefined): Promise<void> {
    if (!this.prisma.isWritable()) return;
    const q = (query ?? '').trim().slice(0, 200);
    if (!q) return;
    const client = this.prisma.getClient();
    if (!client) return;
    try {
      await client.searchMiss.create({
        data: { id: newId(), query: q },
      });
    } catch {
      // 观测失败忽略
    }
  }
}
