import { Inject, Injectable } from '@nestjs/common';
import { normalizeFeatureFailCode } from '@walker/shared/ops';
import { PrismaAdapter } from './prisma.adapter';
import { registerLogResource } from './log-resource.writer';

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
}
