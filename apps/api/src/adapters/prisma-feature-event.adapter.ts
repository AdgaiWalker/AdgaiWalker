import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeFeatureFailCode } from '@walker/shared/ops';
import { PrismaAdapter } from './prisma.adapter';
import { registerLogResource } from './log-resource.writer';

export interface IdempotentFeatureEventInput {
  id: string;
  eventId: string;
  featureKey: string;
  event: string;
  actorType: 'guest' | 'user' | 'owner';
  failCode?: string | null;
  conversationId?: string | null;
  props?: Record<string, unknown> | null;
}

/** 观测写入失败不抛 —— 不得拖垮主请求 */
@Injectable()
export class PrismaFeatureEventAdapter {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  async record(input: {
    id: string;
    featureKey: string;
    event: 'expose' | 'attempt' | 'success' | 'fail';
    actorType: 'guest' | 'user' | 'owner';
    failCode?: string | null;
    props?: Record<string, unknown> | null;
  }): Promise<void> {
    const c = this.prisma.getClient();
    if (!c) return;
    try {
      await c.$transaction(async (tx) => {
        const event = await tx.featureEvent.create({
          data: {
            id: input.id,
            featureKey: input.featureKey,
            event: input.event,
            actorType: input.actorType,
            failCode: input.failCode
              ? normalizeFeatureFailCode(input.failCode)
              : null,
            props: (input.props ?? undefined) as object | undefined,
          },
        });
        await registerLogResource(tx, {
          conversationId: null,
          resourceType: 'event',
          resourceKey: event.id,
          resourceCreatedAt: event.receivedAt,
        });
      });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(
        JSON.stringify({
          level: 'warn',
          msg: 'feature_event_write_failed',
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }

  async recordIdempotentBatch(
    items: ReadonlyArray<IdempotentFeatureEventInput>,
  ): Promise<{ recorded: number; duplicates: number }> {
    if (items.length === 0) return { recorded: 0, duplicates: 0 };
    const c = this.prisma.requireClient();
    const uniqueEventIds = [...new Set(items.map((item) => item.eventId))];

    return c.$transaction(async (tx) => {
      const existing = await tx.featureEvent.findMany({
        where: { eventId: { in: uniqueEventIds } },
        select: { eventId: true },
      });
      const seenEventIds = new Set(
        existing.map((row) => row.eventId).filter((id): id is string => typeof id === 'string'),
      );

      let recorded = 0;
      let duplicates = 0;

      for (const item of items) {
        if (seenEventIds.has(item.eventId)) {
          duplicates += 1;
          continue;
        }
        seenEventIds.add(item.eventId);

        try {
          const created = await tx.featureEvent.create({
            data: {
              id: item.id,
              eventId: item.eventId,
              featureKey: item.featureKey,
              event: item.event,
              actorType: item.actorType,
              failCode: item.failCode
                ? normalizeFeatureFailCode(item.failCode)
                : null,
              conversationId: item.conversationId ?? null,
              props:
                item.props === undefined || item.props === null
                  ? Prisma.JsonNull
                  : (item.props as Prisma.InputJsonValue),
            },
          });
          await registerLogResource(tx, {
            conversationId: created.conversationId ?? null,
            resourceType: 'event',
            resourceKey: created.id,
            resourceCreatedAt: created.receivedAt,
          });
          recorded += 1;
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          ) {
            duplicates += 1;
            continue;
          }
          throw error;
        }
      }

      return { recorded, duplicates };
    });
  }
}
