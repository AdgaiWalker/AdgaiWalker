import { Module } from '@nestjs/common';
import { FsKnowledgeGraph } from '../adapters/fs-knowledge-graph';
import { GraphController } from '../graph/graph.controller';
import { GraphService } from '../graph/graph.service';
import { HealthController } from '../health/health.controller';
import { HealthService } from '../health/health.service';
import { ModelConfigController } from '../model-config/model-config.controller';
import { ModelConfigService } from '../model-config/model-config.service';
import { MediaStorageController } from '../media/media-storage.controller';
import { ObservabilityController } from '../observability/observability.controller';
import { RuntimeMonitorController } from '../observability/runtime-monitor.controller';
import { ActivityController } from '../operations/activity.controller';
import { ActivityService } from '../operations/activity.service';
import { AdminRequestLogController } from '../operations/admin-request-log.controller';
import { AnalyticsRawController } from '../operations/analytics-raw.controller';
import { AnalyticsRawService } from '../operations/analytics-raw.service';
import { OperationsController } from '../operations/operations.controller';
import { OperationsService } from '../operations/operations.service';
import { ConversationLogModule } from './conversation-log.module';
import { ContentModule } from './content.module';

/** 健康检查、运营活动流、后台操作日志、原始分析导出、进程内监控、知识图谱与模型配置 */
@Module({
  imports: [ContentModule, ConversationLogModule],
  controllers: [
    HealthController,
    OperationsController,
    ObservabilityController,
    AdminRequestLogController,
    RuntimeMonitorController,
    ActivityController,
    AnalyticsRawController,
    GraphController,
    ModelConfigController,
    MediaStorageController,
  ],
  providers: [
    HealthService,
    OperationsService,
    ActivityService,
    AnalyticsRawService,
    FsKnowledgeGraph,
    GraphService,
    ModelConfigService,
  ],
  exports: [
    HealthService,
    OperationsService,
    ActivityService,
    AnalyticsRawService,
    GraphService,
    ModelConfigService,
  ],
})
export class OpsModule {}
