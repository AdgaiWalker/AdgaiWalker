import { Controller, Delete, Get, Inject, Param } from '@nestjs/common';
import { ConversationDeletionService } from './conversation-deletion.service';
import { ConversationQueryService } from './conversation-query.service';

@Controller()
export class ConversationController {
  constructor(
    @Inject(ConversationDeletionService) private readonly deletions: ConversationDeletionService,
    @Inject(ConversationQueryService) private readonly conversations: ConversationQueryService,
  ) {}

  @Delete('admin/log-resources/conversations/:conversationId')
  deleteConversation(@Param('conversationId') conversationId: string) {
    return this.deletions.requestDelete(conversationId, 'owner');
  }

  @Get('ops/conversations/:conversationId')
  detail(@Param('conversationId') conversationId: string) {
    return this.conversations.detail(conversationId);
  }
}
