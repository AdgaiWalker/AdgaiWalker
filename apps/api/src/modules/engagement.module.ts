import { Module } from '@nestjs/common';
import { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import { CuspnowJwtVerifier } from '../auth/cuspnow-jwt.verifier';
import { TurnstileVerifier } from '../auth/turnstile.verifier';
import { EngagementController } from '../engagement/engagement.controller';
import { EngagementService } from '../engagement/engagement.service';
import { JourneyEventsController } from '../engagement/journey-events.controller';
import { JourneyEventsService } from '../engagement/journey-events.service';
import { IntakeController } from '../intake/intake.controller';
import { IntakeService } from '../intake/intake.service';
import { AssistantRuntimeModule } from './assistant-runtime.module';

/** 访客提问卡口（Intake）与读者互动（点赞、内容反馈、站内搜空记录、行为轨迹采集） */
@Module({
  imports: [AssistantRuntimeModule],
  controllers: [
    IntakeController,
    EngagementController,
    JourneyEventsController,
  ],
  providers: [
    PrismaClueRepository,
    { provide: TurnstileVerifier, useFactory: () => new TurnstileVerifier() },
    { provide: CuspnowJwtVerifier, useFactory: () => new CuspnowJwtVerifier() },
    IntakeService,
    EngagementService,
    JourneyEventsService,
  ],
  exports: [
    PrismaClueRepository,
    IntakeService,
    EngagementService,
    JourneyEventsService,
  ],
})
export class EngagementModule {}
