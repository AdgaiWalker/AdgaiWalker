import { Module } from '@nestjs/common';
import { ContentModule } from '../modules/content.module';
import { GoodloopSyncController } from './goodloop-sync.controller';
import { GoodloopSyncService } from './goodloop-sync.service';
import { GoodloopSyncStore } from './goodloop-sync.store';
import { GoodloopTreePresenter } from './goodloop-tree.presenter';
import { GoodloopVerifierService } from './goodloop-verifier.service';

/** Goodloop（goodloop.si）后台发布私网控制面模块（零 Prisma 迁移，严格单向 DAG）。 */
@Module({
  imports: [ContentModule],
  controllers: [GoodloopSyncController],
  providers: [
    { provide: GoodloopSyncStore, useFactory: () => new GoodloopSyncStore() },
    GoodloopTreePresenter,
    GoodloopVerifierService,
    GoodloopSyncService,
  ],
  exports: [GoodloopSyncStore, GoodloopTreePresenter, GoodloopVerifierService, GoodloopSyncService],
})
export class GoodloopSyncModule {}
