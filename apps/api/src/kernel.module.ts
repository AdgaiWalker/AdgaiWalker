import { Module } from '@nestjs/common';
import { AssistantModule } from './modules/assistant.module';
import { ContentModule } from './modules/content.module';
import { CoreInfraModule } from './modules/core-infra.module';
import { OpsModule } from './modules/ops.module';

/** 全站业务领域根组合模块：严格单向 DAG（CoreInfraModule ← ContentModule/AssistantModule ← OpsModule） */
@Module({
  imports: [CoreInfraModule, ContentModule, AssistantModule, OpsModule],
  exports: [CoreInfraModule, ContentModule, AssistantModule, OpsModule],
})
export class KernelModule {}
