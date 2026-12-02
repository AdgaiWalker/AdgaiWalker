import { Controller, Get, Inject, Param } from '@nestjs/common';
import { ConversationQueryService } from './conversation-query.service';

@Controller('ops/conversations')
export class ConversationQueryController {
  constructor(@Inject(ConversationQueryService) private readonly conversations: ConversationQueryService) {}

  @Get(':conversationId')
  detail(@Param('conversationId') conversationId: string) {
    return this.conversations.detail(conversationId);
  }
}
