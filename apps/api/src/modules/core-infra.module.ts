import { Global, Module } from '@nestjs/common';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { PrismaOperationsJournal } from '../adapters/prisma-operations-journal';
import { PrismaFeatureEventAdapter } from '../adapters/prisma-feature-event.adapter';
import { InMemoryRuntimeLogBuffer, InMemoryRuntimeMetricsBuffer } from '../adapters/in-memory-runtime-buffer';
import { InMemoryRateLimiter } from '../adapters/memory-rate-limit.adapter';
import { FsModelDirectory } from '../adapters/fs-model-directory';
import { FsModelCredential } from '../adapters/fs-model-credential';
import { FsMediaStorageConfig } from '../adapters/fs-media-storage-config';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';

const INFRA_EXPORTS = [
  PrismaAdapter,
  PrismaOperationsJournal,
  PrismaFeatureEventAdapter,
  InMemoryRuntimeLogBuffer,
  InMemoryRuntimeMetricsBuffer,
  InMemoryRateLimiter,
  FsModelDirectory,
  FsModelCredential,
  FsMediaStorageConfig,
  FsContentFileRepository,
  FsPublicSnapshotRepository,
];

/** 全站共享基础能力（数据库、事务审计、进程内观测缓冲、限流器、模型配置目录、媒体存储配置、内容目录与快照） */
@Global()
@Module({
  providers: [
    PrismaAdapter,
    PrismaOperationsJournal,
    PrismaFeatureEventAdapter,
    InMemoryRuntimeLogBuffer,
    InMemoryRuntimeMetricsBuffer,
    InMemoryRateLimiter,
    { provide: FsModelDirectory, useFactory: () => new FsModelDirectory() },
    { provide: FsModelCredential, useFactory: () => new FsModelCredential() },
    { provide: FsMediaStorageConfig, useFactory: () => new FsMediaStorageConfig() },
    FsContentFileRepository,
    { provide: FsPublicSnapshotRepository, useFactory: () => new FsPublicSnapshotRepository() },
  ],
  exports: INFRA_EXPORTS,
})
export class CoreInfraModule {}
