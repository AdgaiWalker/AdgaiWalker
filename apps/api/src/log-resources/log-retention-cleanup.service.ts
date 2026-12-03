import {
  Inject,
  Injectable } from '@nestjs/common';
import { ConversationDeletionService } from './conversation-deletion.service';
import { LogResourceService } from './log-resource.service';

const CLEANUP_BATCH_LIMIT = 1_000;
const CLEANUP_PASS_LIMIT = 10_000;

@Injectable()
export class LogRetentionCleanupService {
  constructor(
    @Inject(LogResourceService) private readonly logs: LogResourceService,
    @Inject(ConversationDeletionService) private readonly deletions: ConversationDeletionService,
  ) {}

  async cleanupExpired(now = new Date()): Promise<{ conversations: number; resources: number }> {
    let conversations = 0;
    let resources = 0;

    for (let pass = 0; pass < CLEANUP_PASS_LIMIT; pass += 1) {
      const expired = await this.logs.expiredResources(now, CLEANUP_BATCH_LIMIT);
      if (expired.length === 0) return { conversations, resources };

      const conversationIds = [...new Set(expired.flatMap((resource) => resource.conversationId ? [resource.conversationId] : []))];
      for (const conversationId of conversationIds) {
        const task = await this.deletions.requestDelete(conversationId, 'retention-policy');
        if (task.state !== 'completed') throw new Error('retention-cleanup-incomplete');
        conversations += 1;
      }

      for (const resource of expired.filter((item) => !item.conversationId)) {
        await this.deletions.removeResource(resource);
        resources += 1;
      }
    }

    throw new Error('retention-cleanup-pass-limit');
  }
}
