import type { ModuleMetadata } from '@nestjs/common';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';
import { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { GitPlumbingContentReleaseRunner } from '../adapters/git-plumbing-content-release.runner';
import { HttpWebsiteDeploymentVerifier } from '../adapters/http-website-deployment-verifier';
import { PrismaContentChangeRepository } from '../adapters/prisma-content-change.repository';
import { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import { CONTENT_CHANGE_REPOSITORY } from '../ports/content-change.repository';
import { CONTENT_MUTATION_SERVICE } from '../ports/content-mutation.port';
import { ContentLedgerService } from '../content-ledger/content-ledger.service';
import { ContentSyncController, GithubWebhookController } from '../content-sync/content-sync.controller';
import { ContentSyncService } from '../content-sync/content-sync.service';
import { ContentAdminController } from '../content-admin/content-admin.controller';
import { ContentAdminService } from '../content-admin/content-admin.service';
import { ContentMutationService } from '../content-mutation/content-mutation.service';
import { ContentReleaseController } from '../content-release/content-release.controller';
import { ContentReleaseService } from '../content-release/content-release.service';

/** 内容工作台、双端同步、单篇原子发布与不可变版本演进 */
export const kernelContentRegistry = {
  controllers: [
    // 路由顺序约束：sync 必须在 ContentAdminController 之前注册 ——
    // 后者已有 @Get(':slug')，注册在前会把 'sync' 当 slug 吃掉
    ContentSyncController,
    GithubWebhookController,
    ContentAdminController,
    ContentReleaseController,
  ] satisfies NonNullable<ModuleMetadata['controllers']>,
  providers: [
    ContentSyncService,
    FsContentFileRepository,
    NodeGitStatusRepository,
    { provide: FsContentLock, useFactory: () => new FsContentLock() },
    { provide: CONTENT_CHANGE_REPOSITORY, useClass: PrismaContentChangeRepository },
    PrismaContentReleaseRepository,
    FsArticleVersionStore,
    { provide: CONTENT_MUTATION_SERVICE, useClass: ContentMutationService },
    ContentLedgerService,
    ContentReleaseService,
    GitPlumbingContentReleaseRunner,
    ContentAdminService,
    HttpWebsiteDeploymentVerifier,
    { provide: FsPublicSnapshotRepository, useFactory: () => new FsPublicSnapshotRepository() },
  ] satisfies NonNullable<ModuleMetadata['providers']>,
};
