import { Module } from '@nestjs/common';
import { AiNextStepAdapter } from '../adapters/ai-nextstep.adapter';
import { DshAgentRunner } from '../adapters/dsh-agent.runner';
import { FsAssistantEventSpool } from '../adapters/fs-assistant-event-spool';
import { FsDeletionManifestStore } from '../adapters/fs-deletion-manifest.store';
import { FsLogResourceCleaner } from '../adapters/fs-log-resource.cleaner';
import { FsModelDirectory } from '../adapters/fs-model-directory';
import { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { HarnessAssistantAdapter } from '../adapters/harness-assistant.adapter';
import { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import { PrismaConversationDeletionRepository } from '../adapters/prisma-conversation-deletion.repository';
import { PrismaConversationQueryRepository } from '../adapters/prisma-conversation-query.repository';
import { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import { PrismaLogResourceRepository } from '../adapters/prisma-log-resource.repository';
import { RuleAssistantAdapter } from '../adapters/rule-assistant.adapter';
import { AssistantEventRecorder } from '../assistant/assistant-event-recorder.service';
import { AssistantController } from '../assistant/assistant.controller';
import { JevFastPathService } from '../assistant/jev-fast-path.service';
import { PublicAssistantService } from '../assistant/public-assistant.service';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { EngagementController } from '../engagement/engagement.controller';
import { EngagementService } from '../engagement/engagement.service';
import { IntakeController } from '../intake/intake.controller';
import { IntakeService } from '../intake/intake.service';
import { ConversationDeletionController } from '../log-resources/conversation-deletion.controller';
import { ConversationDeletionService } from '../log-resources/conversation-deletion.service';
import { ConversationQueryController } from '../log-resources/conversation-query.controller';
import { ConversationQueryService } from '../log-resources/conversation-query.service';
import { DeletionManifestReplayService } from '../log-resources/deletion-manifest-replay.service';
import { LogResourceService } from '../log-resources/log-resource.service';
import { LogRetentionCleanupService } from '../log-resources/log-retention-cleanup.service';
import { ASSISTANT_RUNNER, RULE_ASSISTANT } from '../ports/assistant-runner.port';
import { NEXT_STEP_STRATEGY } from '../ports/nextstep.port';
import { ResidentDshBroker } from '../runtime/resident-dsh-broker';

/** 访客问答、提问卡口、唯一常驻 dsh、对话留存/删除与读者反馈 */
@Module({
  controllers: [
    IntakeController,
    AssistantController,
    ConversationDeletionController,
    ConversationQueryController,
    EngagementController,
  ],
  providers: [
    PrismaClueRepository,
    {
      provide: ResidentDshBroker,
      inject: [FsModelDirectory],
      useFactory: (directory: FsModelDirectory) => new ResidentDshBroker(null, directory),
    },
    {
      provide: DshAgentRunner,
      inject: [APP_CONFIG, ResidentDshBroker, FsModelDirectory],
      useFactory: (config: AppConfigPort, broker: ResidentDshBroker, directory: FsModelDirectory) =>
        new DshAgentRunner(config, broker, directory),
    },
    {
      provide: NEXT_STEP_STRATEGY,
      inject: [APP_CONFIG, DshAgentRunner, FsSiteContentIndex],
      useFactory: (config: AppConfigPort, runner: DshAgentRunner, index: FsSiteContentIndex) =>
        new AiNextStepAdapter(config, runner, index),
    },
    PrismaConversationRepository,
    {
      provide: FsAssistantEventSpool,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfigPort) => new FsAssistantEventSpool(config.getDatabaseUrl()),
    },
    AssistantEventRecorder,
    PrismaLogResourceRepository,
    FsLogResourceCleaner,
    PrismaConversationDeletionRepository,
    { provide: FsDeletionManifestStore, useFactory: () => new FsDeletionManifestStore() },
    LogResourceService,
    ConversationDeletionService,
    DeletionManifestReplayService,
    LogRetentionCleanupService,
    PrismaConversationQueryRepository,
    ConversationQueryService,
    PrismaGuestQuotaAdapter,
    FsSiteContentIndex,
    PrismaAssistantRepository,
    { provide: RuleAssistantAdapter, useClass: RuleAssistantAdapter },
    { provide: RULE_ASSISTANT, useExisting: RuleAssistantAdapter },
    {
      provide: ASSISTANT_RUNNER,
      inject: [APP_CONFIG, FsSiteContentIndex, RuleAssistantAdapter, ResidentDshBroker, FsModelDirectory],
      useFactory: (
        config: AppConfigPort,
        index: FsSiteContentIndex,
        rule: RuleAssistantAdapter,
        broker: ResidentDshBroker,
        directory: FsModelDirectory,
      ) => new HarnessAssistantAdapter(config, index, rule, broker, undefined, directory),
    },
    PublicAssistantService,
    JevFastPathService,
    IntakeService,
    EngagementService,
  ],
  exports: [
    ConversationQueryService,
    ConversationDeletionService,
    LogResourceService,
    DeletionManifestReplayService,
    LogRetentionCleanupService,
    PublicAssistantService,
    IntakeService,
    EngagementService,
    PrismaConversationRepository,
    PrismaConversationQueryRepository,
    PrismaAssistantRepository,
    FsAssistantEventSpool,
    FsSiteContentIndex,
    ResidentDshBroker,
  ],
})
export class AssistantModule {}
