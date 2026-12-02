import type { ModuleMetadata } from '@nestjs/common';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { PrismaOperationsJournal } from '../adapters/prisma-operations-journal';
import { InMemoryRuntimeLogBuffer, InMemoryRuntimeMetricsBuffer } from '../adapters/in-memory-runtime-buffer';
import { FsKnowledgeGraph } from '../adapters/fs-knowledge-graph';
import { FsModelDirectory } from '../adapters/fs-model-directory';
import { FsModelCredential } from '../adapters/fs-model-credential';
import { OPERATIONS_JOURNAL } from '../ports/operations-journal.port';
import { HealthController } from '../health/health.controller';
import { HealthService } from '../health/health.service';
import { OperationsController } from '../operations/operations.controller';
import { OperationsService } from '../operations/operations.service';
import { AdminRequestLogController } from '../operations/admin-request-log.controller';
import { RuntimeMonitorController } from '../operations/runtime-monitor.controller';
import { ActivityController } from '../operations/activity.controller';
import { ActivityService } from '../operations/activity.service';
import { ObservabilityController } from '../observability/observability.controller';
import { ObservabilityService } from '../observability/observability.service';
import { GraphController } from '../graph/graph.controller';
import { GraphService } from '../graph/graph.service';
import { ModelConfigController } from '../model-config/model-config.controller';
import { ModelConfigService } from '../model-config/model-config.service';

/** 基础设施、健康检查、数据库、模型配置、运营活动流、运行监控与知识图谱 */
export const kernelCoreRegistry = {
  controllers: [
    HealthController,
    OperationsController,
    ObservabilityController,
    AdminRequestLogController,
    RuntimeMonitorController,
    ActivityController,
    GraphController,
    ModelConfigController,
  ] satisfies NonNullable<ModuleMetadata['controllers']>,
  providers: [
    PrismaAdapter,
    HealthService,
    OperationsService,
    { provide: OPERATIONS_JOURNAL, useClass: PrismaOperationsJournal },
    // 进程内运行监控缓冲：采集侧（main.ts 的 tee logger、请求中间件）与查询侧
    // （RuntimeMonitorController）必须拿到同一个实例，所以只能在这里单点接线。
    InMemoryRuntimeLogBuffer,
    InMemoryRuntimeMetricsBuffer,
    // 活动流是纯读取时聚合（访客对话/反馈/搜空词的投影），无自身存储
    ActivityService,
    ObservabilityService,
    FsKnowledgeGraph,
    GraphService,
    { provide: FsModelDirectory, useFactory: () => new FsModelDirectory() },
    { provide: FsModelCredential, useFactory: () => new FsModelCredential() },
    ModelConfigService,
  ] satisfies NonNullable<ModuleMetadata['providers']>,
};
