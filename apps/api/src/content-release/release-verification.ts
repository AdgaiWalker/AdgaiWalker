import {
  HttpStatus,
  type Logger } from '@nestjs/common';
import {
  requireVersionNote,
  resolvePublicSiteUrl,
  type ContentRelease,
  type ReleaseVerificationResult,
  } from '@walker/shared';
import { fetchVerifiedPublicManifest } from '../adapters/live-public-manifest';
import { ApiError,
  validationError } from '../common/http-error';
import type { FsArticleVersionStore,
} from '../adapters/fs-article-version-store';
import type { PrismaContentChangeRepository } from '../adapters/prisma-content-change.repository';
import type { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import type { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import type { FsPublicSnapshotRepository, VerifiedPublicSnapshot } from '../adapters/fs-public-snapshot.repository';
import type { HttpWebsiteDeploymentVerifier, VerifyWebsiteDeploymentResult } from '../adapters/http-website-deployment-verifier';

export interface ReleaseVerificationDeps {
  releasesRepo?: PrismaContentReleaseRepository;
  websiteVerifier?: HttpWebsiteDeploymentVerifier;
  articleVersions?: FsArticleVersionStore;
  files?: FsContentFileRepository;
  changesRepo?: PrismaContentChangeRepository;
  publicSnapshots?: FsPublicSnapshotRepository;
  log: Logger;
}

/**
 * 固化不可变公开版本（fail-open：网页上线优先）。
 * 对账红线：若批准后文件又被改写（appliedHash !== 当前文件 hash），拒绝写入防把未上线草稿记为已发布。
 */
async function archivePublishedVersion(
  deps: ReleaseVerificationDeps,
  release: ContentRelease,
  verifiedAt: string,
): Promise<void> {
  if (!deps.articleVersions) return;
  try {
    const doc = await deps.files?.get(release.target.slug);
    const trimmedNote = release.versionNote?.trim() ?? '';
    const change = deps.changesRepo ? await deps.changesRepo.findById(release.changeId) : null;
    const appliedHash = change?.appliedHash ?? null;
    if (!doc) throw new Error('version-source-file-missing');
    if (appliedHash !== null && appliedHash !== doc.hash) {
      throw new Error(
        `version-source-drift: 线上内容是 appliedHash=${appliedHash.slice(0, 12)} 的版本，` +
          `当前文件已是 ${doc.hash.slice(0, 12)}（未上线的新草稿），拒绝把草稿记成已发布版本`,
      );
    }
    if (trimmedNote) {
      await deps.articleVersions.appendVersion({
        slug: release.target.slug,
        rawBody: doc.raw,
        note: requireVersionNote(trimmedNote),
        publishedAt: verifiedAt,
        releaseId: release.id,
      });
    } else {
      await deps.articleVersions.syncLatestVersion({
        slug: release.target.slug,
        rawBody: doc.raw,
        publishedAt: verifiedAt,
        releaseId: release.id,
      });
    }
  } catch (err: unknown) {
    deps.log.error(
      `版本历史写入失败 releaseId=${release.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** 问答快照切换（C17）：独立记录 SYNCING → SYNCED/FAILED，失败不回滚网页 PUBLISHED 事实。 */
async function syncAssistantSnapshot(
  deps: ReleaseVerificationDeps,
  release: ContentRelease,
  siteBase: string,
  preverifiedManifest?: VerifiedPublicSnapshot,
): Promise<ContentRelease> {
  if (!deps.publicSnapshots || !deps.releasesRepo) return release;
  try {
    await deps.releasesRepo.updateIndexState({ id: release.id, assistantIndexState: 'SYNCING' });
    const manifest = preverifiedManifest ?? (await fetchVerifiedPublicManifest({ siteBase }));
    const targetEntry = manifest.items?.find((item) => item.slug === release.target.slug);
    if (!targetEntry || targetEntry.hash !== release.sourceHash) {
      throw new Error('manifest-missing-target-version');
    }
    await deps.publicSnapshots.publish(manifest);
    return await deps.releasesRepo.updateIndexState({
      id: release.id,
      assistantIndexState: 'SYNCED',
      publishedSnapshotId: manifest.collectionHash,
    });
  } catch (err: unknown) {
    deps.log.error(
      `问答快照同步失败 releaseId=${release.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return deps.releasesRepo.updateIndexState({ id: release.id, assistantIndexState: 'FAILED' });
  }
}

/** 线上版本核验（PRD A10 / C16）：必须确证目标 hash 才推进 VERIFYING → PUBLISHED。 */
export async function verifyContentRelease(
  deps: ReleaseVerificationDeps,
  releaseId: string,
  preverified?: VerifyWebsiteDeploymentResult,
): Promise<ReleaseVerificationResult> {
  if (!deps.releasesRepo) throw validationError('content-release-repository-unavailable');
  if (!deps.websiteVerifier) throw validationError('website-verifier-unavailable');

  const release = await deps.releasesRepo.findById(releaseId);
  if (!release) throw new ApiError('content-release-not-found', HttpStatus.NOT_FOUND, '找不到发布记录');

  if (release.stage === 'PUBLISHED') {
    return {
      releaseId: release.id,
      stage: release.stage,
      assistantIndexState: release.assistantIndexState,
      publishedSnapshotId: release.publishedSnapshotId,
      verified: true,
      verifiedHash: release.verifiedHash,
      reason: release.assistantIndexState === 'FAILED' ? 'assistant-index-sync-failed' : null,
    };
  }

  if (release.stage !== 'VERIFYING') {
    throw new ApiError(
      'content-release-not-verifying',
      HttpStatus.CONFLICT,
      `只有待核验的发布才能核验，当前状态：${release.stage}`,
    );
  }

  const base = resolvePublicSiteUrl(process.env.PUBLIC_SITE_URL);
  const url = `${base}/posts/${encodeURIComponent(release.target.slug)}`;
  const verification =
    preverified?.ok === true && preverified.verifiedHash === release.sourceHash
      ? preverified
      : await deps.websiteVerifier.verify(url, {
          slug: release.target.slug,
          expectedHash: release.sourceHash,
        });

  if (verification.ok !== true || verification.verifiedHash !== release.sourceHash) {
    return {
      releaseId: release.id,
      stage: release.stage,
      assistantIndexState: release.assistantIndexState,
      publishedSnapshotId: release.publishedSnapshotId,
      verified: false,
      verifiedHash: verification.verifiedHash ?? null,
      reason: verification.reason ?? 'online-hash-not-confirmed',
    };
  }

  const verifiedAt = new Date().toISOString();
  const updated = await deps.releasesRepo.updateStage({
    id: release.id,
    stage: 'PUBLISHED',
    verifiedHash: release.sourceHash,
    verifiedAt,
  });

  await archivePublishedVersion(deps, release, verifiedAt);
  const finalRelease = await syncAssistantSnapshot(deps, updated, base, verification.verifiedManifest);

  return {
    releaseId: finalRelease.id,
    stage: finalRelease.stage,
    assistantIndexState: finalRelease.assistantIndexState,
    publishedSnapshotId: finalRelease.publishedSnapshotId,
    verified: true,
    verifiedHash: finalRelease.verifiedHash,
    reason: finalRelease.assistantIndexState === 'FAILED' ? 'assistant-index-sync-failed' : null,
  };
}
