import { Module } from '@nestjs/common';
import { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import { EngagementController } from '../engagement/engagement.controller';
import { EngagementService } from '../engagement/engagement.service';
import { IntakeController } from '../intake/intake.controller';
import { IntakeService } from '../intake/intake.service';
import { AssistantRuntimeModule } from './assistant-runtime.module';

/** 访客提问卡口（Intake）与读者互动（点赞、内容反馈、站内搜空记录） */
@Module({
  imports: [AssistantRuntimeModule],
  controllers: [
    IntakeController,
    EngagementController,
  ],
  providers: [
    PrismaClueRepository,
    IntakeService,
    EngagementService,
  ],
  exports: [
    PrismaClueRepository,
    IntakeService,
    EngagementService,
  ],
})
export class EngagementModule {}
