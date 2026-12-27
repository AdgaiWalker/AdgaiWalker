import { Module } from '@nestjs/common';
import { GoodloopSyncModule } from './goodloop-sync/goodloop-sync.module';
import { AssistantRuntimeModule } from './modules/assistant-runtime.module';
import { AssistantModule } from './modules/assistant.module';
import { ContentModule } from './modules/content.module';
import { ConversationLogModule } from './modules/conversation-log.module';
import { CoreInfraModule } from './modules/core-infra.module';
import { EngagementModule } from './modules/engagement.module';
import { OpsModule } from './modules/ops.module';
import { RiversModule } from './modules/rivers.module';

/** 全站业务领域根组合模块：严格单向 DAG */
@Module({
  imports: [
    CoreInfraModule,
    ContentModule,
    AssistantRuntimeModule,
    ConversationLogModule,
    EngagementModule,
    AssistantModule,
    GoodloopSyncModule,
    RiversModule,
    OpsModule,
  ],
  exports: [
    CoreInfraModule,
    ContentModule,
    AssistantRuntimeModule,
    ConversationLogModule,
    EngagementModule,
    AssistantModule,
    GoodloopSyncModule,
    RiversModule,
    OpsModule,
  ],
})
export class KernelModule {}
