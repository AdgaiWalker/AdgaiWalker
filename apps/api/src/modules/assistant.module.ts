import { Module } from '@nestjs/common';
import { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import { AssistantEventRecorder } from '../assistant/assistant-event-recorder.service';
import { AssistantController } from '../assistant/assistant.controller';
import { PublicAssistantService } from '../assistant/public-assistant.service';
import { AssistantRuntimeModule } from './assistant-runtime.module';
import { ConversationLogModule } from './conversation-log.module';

/** 访客公开问答网关与交互事件记录 */
@Module({
  imports: [AssistantRuntimeModule, ConversationLogModule],
  controllers: [AssistantController],
  providers: [
    AssistantEventRecorder,
    PrismaAssistantRepository,
    PublicAssistantService,
  ],
  exports: [
    PublicAssistantService,
    AssistantEventRecorder,
    PrismaAssistantRepository,
  ],
})
export class AssistantModule {}
