/**
 * 观测事件写入服务（外部 agent 经 MCP 调用后的观测回写）。
 */
import { Inject, Injectable } from '@nestjs/common';
import { storageUnavailable } from '../common/http-error';
import { newId } from '../common/ids';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { PrismaAdapter } from '../adapters/prisma.adapter';

/** 管理侧事件写入入参（外部 agent 等；featureKey 字典校验在 HTTP 层） */
export type FeatureEventIngestInput = {
  featureKey: string;
  event: 'expose' | 'attempt' | 'success' | 'fail';
  actorType: 'guest' | 'user' | 'owner';
  failCode?: string | null;
  props?: Record<string, unknown> | null;
};

@Injectable()
export class ObservabilityService {
  constructor(
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Inject(PrismaFeatureEventAdapter) private readonly events: PrismaFeatureEventAdapter,
  ) {}

  /**
   * 管理侧事件写入（外部 agent 经 MCP 调用后的观测回写）。
   * 只落事件、不碰业务状态：记录不得改变业务结果。
   */
  async recordEvent(
    input: FeatureEventIngestInput,
  ): Promise<{ recorded: true }> {
    if (!this.prisma.isWritable()) throw storageUnavailable();
    await this.events.record({
      id: newId(),
      featureKey: input.featureKey,
      event: input.event,
      actorType: input.actorType,
      failCode: input.failCode ?? null,
      props: input.props ?? null,
    });
    return { recorded: true };
  }
}
