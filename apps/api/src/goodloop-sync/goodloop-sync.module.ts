import { Module } from '@nestjs/common';
import { FsRiversConfig } from '../adapters/fs-rivers-config';
import { ContentModule } from '../modules/content.module';
import { GoodloopSyncController } from './goodloop-sync.controller';
import { GoodloopSyncService } from './goodloop-sync.service';
import { GoodloopSyncStore } from './goodloop-sync.store';
import { RiversConfigController } from './rivers-config.controller';

/** Goodloop（goodloop.si）后台发布私网控制面模块（零 Prisma 迁移，严格单向 DAG）。 */
@Module({
  imports: [ContentModule],
  controllers: [GoodloopSyncController, RiversConfigController],
  providers: [
    { provide: GoodloopSyncStore, useFactory: () => new GoodloopSyncStore() },
    { provide: FsRiversConfig, useFactory: () => new FsRiversConfig() },
    GoodloopSyncService,
  ],
  exports: [GoodloopSyncStore, GoodloopSyncService, FsRiversConfig],
})
export class GoodloopSyncModule {}
