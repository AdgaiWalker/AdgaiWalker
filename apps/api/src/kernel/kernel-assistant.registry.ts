import path from 'node:path';
import type { ModuleMetadata } from '@nestjs/common';
import { PrismaClueRepository } from '../adapters/prisma-clue.repository';
import { AiNextStepAdapter } from '../adapters/ai-nextstep.adapter';
import { DshAgentRunner } from '../adapters/dsh-agent.runner';
import { FsModelDirectory } from '../adapters/fs-model-directory';
import { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { FsAssistantEventSpool } from '../adapters/fs-assistant-event-spool';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { PrismaAssistantRepository } from '../adapters/prisma-assistant.repository';
import { RuleAssistantAdapter } from '../adapters/rule-assistant.adapter';
import { HarnessAssistantAdapter } from '../adapters/harness-assistant.adapter';
import { PrismaLogResourceRepository } from '../adapters/prisma-log-resource.repository';
import { FsLogResourceCleaner } from '../adapters/fs-log-resource.cleaner';
import { PrismaConversationDeletionRepository } from '../adapters/prisma-conversation-deletion.repository';
import { FsDeletionManifestStore } from '../adapters/fs-deletion-manifest.store';
import { PrismaConversationQueryRepository } from '../adapters/prisma-conversation-query.repository';
import { PrismaConversationExportRepository } from '../adapters/prisma-conversation-export.repository';
import { FsConversationExportFileStore } from '../adapters/fs-conversation-export-file-store';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { NEXT_STEP_STRATEGY } from '../ports/nextstep.port';
import { ASSISTANT_RUNNER, RULE_ASSISTANT } from '../ports/assistant-runner.port';
import { CONVERSATION_EXPORT_REPOSITORY } from '../ports/conversation-export.repository';
import { CONVERSATION_EXPORT_FILE_STORE } from '../ports/conversation-export-file-store.port';
import { CONVERSATION_EXPORT_REVOKER } from '../ports/conversation-export-revoker.port';
import { AssistantEventRecorder } from '../assistant/assistant-event-recorder.service';
import { AssistantController } from '../assistant/assistant.controller';
import { PublicAssistantService } from '../assistant/public-assistant.service';
import { JevFastPathService } from '../assistant/jev-fast-path.service';
import { InsightsController } from '../insights/insights.controller';
import { InsightsService } from '../insights/insights.service';
import { IntakeController } from '../intake/intake.controller';
import { IntakeService } from '../intake/intake.service';
import { EngagementController } from '../engagement/engagement.controller';
import { EngagementService } from '../engagement/engagement.service';
import { LogResourceController } from '../log-resources/log-resource.controller';
import { LogResourceService } from '../log-resources/log-resource.service';
import { ConversationDeletionController } from '../log-resources/conversation-deletion.controller';
import { ConversationDeletionService } from '../log-resources/conversation-deletion.service';
import { DeletionManifestReplayService } from '../log-resources/deletion-manifest-replay.service';
import { LogRetentionCleanupService } from '../log-resources/log-retention-cleanup.service';
import { ConversationQueryController } from '../log-resources/conversation-query.controller';
import { ConversationQueryService } from '../log-resources/conversation-query.service';
import { ConversationExportController } from '../log-resources/conversation-export.controller';
import { ConversationExportService } from '../log-resources/conversation-export.service';

/** 访客问答、提问卡口、对话归档/导出/删除、日志资源治理与读者反馈 */
export const kernelAssistantRegistry = {
  controllers: [
    IntakeController,
    AssistantController,
    InsightsController,
    LogResourceController,
    ConversationDeletionController,
    ConversationQueryController,
    ConversationExportController,
    EngagementController,
  ] satisfies NonNullable<ModuleMetadata['controllers']>,
  providers: [
    PrismaClueRepository,
    {
      provide: DshAgentRunner,
      inject: [APP_CONFIG, FsModelDirectory],
      useFactory: (config: AppConfigPort, directory: FsModelDirectory) => new DshAgentRunner(config, null, directory),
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
    { provide: CONVERSATION_EXPORT_REPOSITORY, useClass: PrismaConversationExportRepository },
    {
      provide: CONVERSATION_EXPORT_FILE_STORE,
      useFactory: () => new FsConversationExportFileStore(process.env.WALKER_EXPORT_DIR?.trim() || path.resolve('data/exports')),
    },
    ConversationExportService,
    { provide: CONVERSATION_EXPORT_REVOKER, useExisting: ConversationExportService },
    InMemoryRateLimiter,
    PrismaGuestQuotaAdapter,
    FsSiteContentIndex,
    PrismaAssistantRepository,
    { provide: RuleAssistantAdapter, useClass: RuleAssistantAdapter },
    { provide: RULE_ASSISTANT, useExisting: RuleAssistantAdapter },
    {
      provide: ASSISTANT_RUNNER,
      inject: [APP_CONFIG, FsSiteContentIndex, RuleAssistantAdapter],
      useFactory: (
        config: AppConfigPort,
        index: FsSiteContentIndex,
        rule: RuleAssistantAdapter,
      ) => new HarnessAssistantAdapter(config, index, rule),
    },
    PublicAssistantService,
    JevFastPathService,
    InsightsService,
    PrismaFeatureEventAdapter,
    IntakeService,
    EngagementService,
  ] satisfies NonNullable<ModuleMetadata['providers']>,
};
