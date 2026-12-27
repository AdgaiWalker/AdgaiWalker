import { Module } from '@nestjs/common';
import { FsDeletionManifestStore } from '../adapters/fs-deletion-manifest.store';
import { FsLogResourceCleaner } from '../adapters/fs-log-resource.cleaner';
import { PrismaConversationDeletionRepository } from '../adapters/prisma-conversation-deletion.repository';
import { PrismaConversationQueryRepository } from '../adapters/prisma-conversation-query.repository';
import { PrismaConversationRepository } from '../adapters/prisma-conversation.repository';
import { PrismaLogResourceRepository } from '../adapters/prisma-log-resource.repository';
import { ConversationDeletionController } from '../log-resources/conversation-deletion.controller';
import { ConversationDeletionService } from '../log-resources/conversation-deletion.service';
import { ConversationQueryController } from '../log-resources/conversation-query.controller';
import { ConversationQueryService } from '../log-resources/conversation-query.service';
import { DeletionManifestReplayService } from '../log-resources/deletion-manifest-replay.service';
import { LogResourceService } from '../log-resources/log-resource.service';
import { LogRetentionCleanupService } from '../log-resources/log-retention-cleanup.service';
import { AssistantRuntimeModule } from './assistant-runtime.module';

/** 对话留存、查询、墓碑删除、恢复重放与过期清理（确定性注入 CONVERSATION_ABORTER） */
@Module({
  imports: [AssistantRuntimeModule],
  controllers: [
    ConversationDeletionController,
    ConversationQueryController,
  ],
  providers: [
    PrismaConversationRepository,
    PrismaConversationQueryRepository,
    PrismaConversationDeletionRepository,
    PrismaLogResourceRepository,
    FsLogResourceCleaner,
    { provide: FsDeletionManifestStore, useFactory: () => new FsDeletionManifestStore() },
    LogResourceService,
    ConversationDeletionService,
    DeletionManifestReplayService,
    LogRetentionCleanupService,
    ConversationQueryService,
  ],
  exports: [
    PrismaConversationRepository,
    PrismaConversationQueryRepository,
    PrismaConversationDeletionRepository,
    PrismaLogResourceRepository,
    FsLogResourceCleaner,
    FsDeletionManifestStore,
    LogResourceService,
    ConversationDeletionService,
    DeletionManifestReplayService,
    LogRetentionCleanupService,
    ConversationQueryService,
  ],
})
export class ConversationLogModule {}
