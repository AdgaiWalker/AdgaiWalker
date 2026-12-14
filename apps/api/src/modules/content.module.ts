import { Module } from '@nestjs/common';
import { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import { FsContentLock } from '../adapters/fs-content-lock';
import { GitPlumbingContentReleaseRunner } from '../adapters/git-plumbing-content-release.runner';
import { HttpWebsiteDeploymentVerifier } from '../adapters/http-website-deployment-verifier';
import { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import { R2LiveContentPublisher } from '../adapters/r2-live-content.publisher';
import { ContentAdminController } from '../content-admin/content-admin.controller';
import { ContentAdminService } from '../content-admin/content-admin.service';
import { ContentLedgerService } from '../content-ledger/content-ledger.service';
import { ContentMutationService } from '../content-mutation/content-mutation.service';
import { ContentReleaseController } from '../content-release/content-release.controller';
import { ContentReleaseService } from '../content-release/content-release.service';
import { ContentSyncController, GithubWebhookController } from '../content-sync/content-sync.controller';
import { ContentSyncService } from '../content-sync/content-sync.service';
import { MediaController } from '../media/media.controller';
import { MediaService } from '../media/media.service';

/** 内容工作台、双端同步、单篇原子发布、富媒体上传与不可变版本演进 */
@Module({
  controllers: [
    // 路由顺序约束：sync 必须在 ContentAdminController 之前注册 ——
    // 后者已有 @Get(':slug')，注册在前会把 'sync' 当 slug 吃掉
    ContentSyncController,
    GithubWebhookController,
    ContentAdminController,
    ContentReleaseController,
    MediaController,
  ],
  providers: [
    ContentSyncService,
    NodeGitStatusRepository,
    { provide: FsContentLock, useFactory: () => new FsContentLock() },
    PrismaContentReleaseRepository,
    FsArticleVersionStore,
    ContentMutationService,
    ContentLedgerService,
    ContentReleaseService,
    GitPlumbingContentReleaseRunner,
    ContentAdminService,
    HttpWebsiteDeploymentVerifier,
    R2LiveContentPublisher,
    MediaService,
  ],
  exports: [
    ContentLedgerService,
    ContentReleaseService,
    ContentAdminService,
    ContentMutationService,
    ContentSyncService,
    PrismaContentReleaseRepository,
    NodeGitStatusRepository,
    FsContentLock,
    FsArticleVersionStore,
    GitPlumbingContentReleaseRunner,
    HttpWebsiteDeploymentVerifier,
    R2LiveContentPublisher,
    MediaService,
  ],
})
export class ContentModule {}
