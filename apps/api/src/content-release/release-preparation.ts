import { HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { requireVersionNote } from '@walker/shared/content';
import type { ContentRelease, ReleasePreflightResult } from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import { ApiError, validationError } from '../common/http-error';
import type { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import type { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import type { PrismaOperationsJournal } from '../adapters/prisma-operations-journal';
import {
  assertReleasePreflightPassed,
  runReleasePreflight,
  type ReleasePreflightDeps,
} from './release-preflight';

export interface ReleasePreparationDeps extends ReleasePreflightDeps {
  releasesRepo?: PrismaContentReleaseRepository;
  files: FsContentFileRepository;
  journal?: PrismaOperationsJournal;
}

export interface PrepareReleaseInput {
  slug: string;
  actor?: string;
  requestKey?: string;
  versionNote?: string | null;
}

/**
 * 站主发布准备：校验 preflight 门禁与 10 分钟内重入守卫，创建 PREPARED 发布单。
 */
export async function prepareContentRelease(
  deps: ReleasePreparationDeps,
  input: PrepareReleaseInput,
): Promise<ContentRelease> {
  if (!deps.releasesRepo) throw validationError('content-release-repository-unavailable');
  const slug = input.slug.trim();
  if (!slug) throw validationError('slug-required');

  const preflight = await runReleasePreflight(deps, slug);
  assertReleasePreflightPassed(preflight);

  const targetHash = preflight.targetHash;
  if (!targetHash) throw validationError('target-hash-missing');

  const requestKey = input.requestKey?.trim() || `rel_req_${slug}_${targetHash.slice(0, 16)}_${Date.now()}`;
  const existing = await deps.releasesRepo.findByRequestKey(requestKey);
  if (existing) return existing;

  const sourceHash = preflight.publicHash;
  if (!sourceHash) throw validationError('public-hash-missing');

  const versionNote = input.versionNote?.trim() ? requireVersionNote(input.versionNote.trim()) : null;
  const latest = await deps.releasesRepo.findLatestForTarget(slug);
  if (
    latest &&
    (latest.stage === 'COMMITTING' || latest.stage === 'PUSHED' || latest.stage === 'VERIFYING') &&
    latest.sourceHash === sourceHash &&
    (latest.versionNote ?? null) === (versionNote ?? null) &&
    Date.now() - Date.parse(latest.updatedAt) < 10 * 60_000
  ) {
    return latest;
  }

  const latestPublished = await deps.releasesRepo.findLatestPublishedForTarget(slug);
  const publishedHash = latestPublished?.stage === 'PUBLISHED' ? latestPublished.verifiedHash : null;

  return deps.releasesRepo.createOwnerRelease({
    id: `rel_${randomUUID().slice(0, 12)}`,
    slug,
    baseHash: publishedHash ?? sha256Hex(`${targetHash}:prev`),
    sourceHash,
    targetFileHash: targetHash,
    actor: input.actor || 'owner',
    versionNote,
    requestKey,
  });
}

/**
 * 派发前事务复核：校验磁盘正本、发布单版本、线上基线与批准人，原子推进 PREPARED → COMMITTING 并落审计。
 */
export async function commitReleaseDispatch(
  deps: {
    files: FsContentFileRepository;
    journal: PrismaOperationsJournal;
  },
  input: { slug: string; releaseId: string; preflight: ReleasePreflightResult },
): Promise<{ ext: '.md' | '.mdx'; rawContent: string; versionNote: string | null }> {
  const { slug, releaseId, preflight } = input;
  const currentDoc = await deps.files.get(slug);
  if (!currentDoc || currentDoc.hash !== preflight.targetHash || !preflight.publicHash) {
    throw new ApiError('content-release-conflict', HttpStatus.CONFLICT, '正本版本已改变');
  }

  let targetContext!: { ext: '.md' | '.mdx'; rawContent: string; versionNote: string | null };
  await deps.journal.transaction(async (tx) => {
    const release = await tx.releases.findById(releaseId);
    if (
      !release ||
      release.stage !== 'PREPARED' ||
      release.target.slug !== slug ||
      release.sourceHash !== preflight.publicHash ||
      release.publishApproval.binding.candidateHash !== preflight.publicHash
    ) {
      throw new ApiError('content-release-conflict', HttpStatus.CONFLICT, '发布单与当前批准版本不匹配');
    }
    targetContext = {
      ext: currentDoc.ext,
      rawContent: currentDoc.raw,
      versionNote: release.versionNote?.trim() ? release.versionNote.trim() : null,
    };
    const appliedFileHash = await tx.releases.findAppliedFileHash(releaseId);
    if (appliedFileHash !== currentDoc.hash) {
      throw new ApiError('content-release-conflict', HttpStatus.CONFLICT, '已批准文件版本与当前正本不匹配');
    }
    const published = await tx.releases.findLatestPublishedForTarget(slug);
    if (published && release.baseHash !== published.verifiedHash) {
      throw new ApiError('content-release-conflict', HttpStatus.CONFLICT, '线上基线已改变，需重新批准');
    }
    if (!['owner', 'workstation'].includes(release.publishApproval.approvedBy)) {
      throw new ApiError('content-approval-invalid', HttpStatus.CONFLICT, '站主批准身份或授权无效');
    }
    await tx.releases.updateStage({ id: releaseId, stage: 'COMMITTING' });
    await tx.appendAudit({
      id: `release-dispatch-${releaseId}`,
      actor: 'owner',
      action: 'content.release.dispatch',
      targetType: 'content-release',
      targetId: releaseId,
      outcome: 'started',
      beforeHash: release.baseHash,
      afterHash: release.sourceHash,
    });
  });

  return targetContext;
}
