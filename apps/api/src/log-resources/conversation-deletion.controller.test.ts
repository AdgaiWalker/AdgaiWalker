import { describe, expect, it, vi } from 'vitest';
import { ConversationController } from './conversation.controller';
import type { ConversationDeletionService } from './conversation-deletion.service';
import type { ConversationQueryService } from './conversation-query.service';

describe('ConversationController', () => {
  it('deletes by logical conversation ID', async () => {
    const deletionService = {
      requestDelete: vi.fn(async () => ({ id: 'tombstone-1', conversationId: 'conversation-1', state: 'completed' })),
    } as unknown as ConversationDeletionService;
    const queryService = {
      detail: vi.fn(async () => ({ conversationId: 'conversation-1' })),
    } as unknown as ConversationQueryService;
    const controller = new ConversationController(deletionService, queryService);

    await expect(controller.deleteConversation('conversation-1')).resolves.toMatchObject({ state: 'completed' });
    expect(deletionService.requestDelete).toHaveBeenCalledWith('conversation-1', 'owner');

    await expect(controller.detail('conversation-1')).resolves.toMatchObject({ conversationId: 'conversation-1' });
    expect(queryService.detail).toHaveBeenCalledWith('conversation-1');
  });
});
