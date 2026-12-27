import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { PrismaLogResourceRepository } from '../adapters/prisma-log-resource.repository';
import { raceWithBudget } from './assistant-common';

export type AssistantEventRecordInput = Parameters<PrismaConversationRepository['recordEvent']>[0];

export type AssistantEventRecordResult = {
  recorded: boolean;
  duplicate: boolean;
  queued: boolean;
};

const DATABASE_WRITE_BUDGET_MS = 250;

@Injectable()
export class AssistantEventRecorder {
  private readonly logger = new Logger(AssistantEventRecorder.name);

  constructor(
    @Inject(PrismaConversationRepository) private readonly repository: PrismaConversationRepository,
    @Inject(PrismaLogResourceRepository) private readonly resources: PrismaLogResourceRepository,
  ) {}

  async record(event: AssistantEventRecordInput): Promise<AssistantEventRecordResult> {
    if (event.conversationId && await this.hasTombstone(event.conversationId)) {
      return { recorded: false, duplicate: false, queued: false };
    }
    const outcome = await raceWithBudget<'recorded' | 'duplicate' | 'error' | 'timeout'>(
      Promise.resolve()
        .then(() => this.repository.recordEvent(event))
        .catch((error: unknown) => {
          this.logger.warn(`assistant_event_record_failed: ${error instanceof Error ? error.message : String(error)}`);
          return 'error' as const;
        }),
      DATABASE_WRITE_BUDGET_MS,
      'timeout',
      true,
    );
    if (outcome === 'timeout') {
      this.logger.warn(`assistant_event_record_timeout (${DATABASE_WRITE_BUDGET_MS}ms)`);
    }
    if (outcome === 'recorded' || outcome === 'duplicate') {
      return { recorded: outcome === 'recorded', duplicate: outcome === 'duplicate', queued: false };
    }
    return { recorded: false, duplicate: false, queued: false };
  }

  private async hasTombstone(conversationId: string): Promise<boolean> {
    try {
      return await this.resources.hasDeletionTombstone(conversationId);
    } catch {
      return false;
    }
  }
}
