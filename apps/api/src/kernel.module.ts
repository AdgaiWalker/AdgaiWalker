import { Module } from '@nestjs/common';
import { GoodloopSyncModule } from './goodloop-sync/goodloop-sync.module';
import { AssistantModule } from './modules/assistant.module';
import { ContentModule } from './modules/content.module';
import { CoreInfraModule } from './modules/core-infra.module';
import { OpsModule } from './modules/ops.module';

/** 全站业务领域根组合模块：严格单向 DAG（CoreInfraModule ← ContentModule/AssistantModule/GoodloopSyncModule ← OpsModule） */
@Module({
  imports: [CoreInfraModule, ContentModule, AssistantModule, GoodloopSyncModule, OpsModule],
  exports: [CoreInfraModule, ContentModule, AssistantModule, GoodloopSyncModule, OpsModule],
})
export class KernelModule {}
