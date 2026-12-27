import { HttpStatus, type Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  isBrowsePostType,
  missingPublishedPostFields,
  requireVersionNote,
  resolveVisibility,
  validatePublishablePost,
} from '@walker/shared/content';
import { resolvePublicSiteUrl } from '@walker/shared/i18n';
import {
  computePublicItemHashSafe,
  type ContentRelease,
  type ContentReleaseStage,
  type ContentVersionSnapshot,
  type ReleaseCancelResult,
  type ReleaseManifest,
  type ReleaseManifestItem,
  type ReleasePreflightResult,
  type ReleaseReconcileResult,
  type ReleaseVerificationResult,
} from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import { ApiError, validationError } from '../common/http-error';
import type { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import type { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import type { FsContentLock } from '../adapters/fs-content-lock';
import type { FsPublicSnapshotRepository, VerifiedPublicSnapshot } from '../adapters/fs-public-snapshot.repository';
import type { HttpWebsiteDeploymentVerifier, VerifyWebsiteDeploymentResult } from '../adapters/http-website-deployment-verifier';
import { fetchVerifiedPublicManifest } from '../adapters/live-public-manifest';
import type { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import type { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import type { PrismaOperationsJournal } from '../adapters/prisma-operations-journal';

export interface RunningReleaseHandle {
  runId: string;
  releaseId?: string;
  slug: string;
  abortController?: AbortController;
}

export interface PrepareReleaseInput {
  slug: string;
  actor?: string;
  requestKey?: string;
  versionNote?: string | null;
}

export interface ReleaseOpsDeps {
  files?: FsContentFileRepository;
  git?: NodeGitStatusRepository;
  releasesRepo?: PrismaContentReleaseRepository;
  publicSnapshots?: FsPublicSnapshotRepository;
  journal?: PrismaOperationsJournal;
  websiteVerifier?: HttpWebsiteDeploymentVerifier;
  articleVersions?: FsArticleVersionStore;
  contentLock?: FsContentLock;
  log?: Logger;
}

/** 统一校验 preflight 结果；遇到范围冲突抛 409，否则抛带缺口的 400。 */
export function assertReleasePreflightPassed(preflight: ReleasePreflightResult): void {
  if (preflight.ok) return;
  if (preflight.scopeConflict) {
    throw new ApiError('scope-conflict', HttpStatus.CONFLICT, `发布范围冲突：${preflight.scopeConflict.message}`);
  }
  throw validationError(`release-blocked:${preflight.missing.join(',')}`);
}

/** 上线前预检：只读门禁校验，零写动作（PRD A7）。 */
export async function runReleasePreflight(
  deps: Pick<ReleaseOpsDeps, 'files' | 'git'>,
  slug: string,
): Promise<ReleasePreflightResult> {
  if (!deps.files) throw validationError('content-files-unavailable');
  const doc = await deps.files.getDocument(slug);
  if (!doc) throw new ApiError('content-not-found', HttpStatus.NOT_FOUND, '内容不存在');

  const missing = [...missingPublishedPostFields(doc.frontmatter)];
  if (missing.length > 0) {
    return { ok: false, missing, targetSlug: slug, targetHash: null, manifest: null, scopeConflict: null };
  }

  const existingPublicSummaries = new Map<string, string>();
  const allEntries = await deps.files.listLedger().catch(() => []);
  for (const other of allEntries) {
    if (other.slug === slug) continue;
    if (resolveVisibility(other.frontmatter) !== 'public' || !isBrowsePostType(other.type)) continue;
    const sum = typeof other.frontmatter.summary === 'string' ? other.frontmatter.summary.trim() : '';
    if (sum && !existingPublicSummaries.has(sum)) existingPublicSummaries.set(sum, other.slug);
  }

  const validation = validatePublishablePost({ slug, frontmatter: doc.frontmatter, existingPublicSummaries });
  if (!validation.ok) {
    return {
      ok: false,
      missing: validation.missing,
      targetSlug: slug,
      targetHash: null,
      manifest: null,
      scopeConflict: { reason: 'publish-contract-invalid', message: validation.issues.join('；'), details: validation.issues },
    };
  }

  const targetHash = doc.hash;
  const publicHash = computePublicItemHashSafe(slug, doc.frontmatter, doc.body, sha256Hex);
  if (!publicHash) throw validationError('public-hash-missing');

  const snap = deps.git ? await deps.git.snapshot() : null;
  if (!snap?.available) {
    return {
      ok: false,
      missing: [],
      targetSlug: slug,
      targetHash,
      publicHash,
      manifest: null,
      scopeConflict: { reason: 'git-unavailable', message: 'Git 状态不可用，无法进行发布预检', details: [] },
    };
  }

  const items: ReleaseManifestItem[] = [
    { path: `content/log/${slug}${doc.ext || '.md'}`, slug, hash: targetHash, kind: 'content', status: 'modified' },
  ];
  const manifestHash = sha256Hex(JSON.stringify({ targetSlug: slug, targetHash, headCommit: snap.headCommit, items }));
  const manifest: ReleaseManifest = {
    targetSlug: slug,
    targetHash,
    headCommit: snap.headCommit,
    manifestHash,
    items,
    createdAt: new Date().toISOString(),
  };

  return { ok: true, missing: [], targetSlug: slug, targetHash, publicHash, manifest, scopeConflict: null };
}

/** 内容版本快照（TECH-DESIGN §5.2）：三源独立推导，互不覆盖。 */
export async function readContentVersionSnapshot(
  deps: Pick<ReleaseOpsDeps, 'files' | 'releasesRepo' | 'publicSnapshots'>,
  slug: string,
): Promise<ContentVersionSnapshot> {
  const doc = await deps.files?.getDocument(slug);
  const workingHash = doc?.hash ?? null;
  const currentPublicHash = doc ? computePublicItemHashSafe(slug, doc.frontmatter, doc.body, sha256Hex) : null;

  let publishedHash: string | null = null;
  if (deps.releasesRepo) {
    const latest = await deps.releasesRepo.findLatestPublishedForTarget(slug);
    if (latest?.stage === 'PUBLISHED') publishedHash = latest.verifiedHash;
  }

  let indexedHash: string | null = null;
  if (deps.publicSnapshots) {
    try {
      const entry = (await deps.publicSnapshots.readActive()).items?.find((item) => item.slug === slug);
      if (entry) indexedHash = entry.hash;
    } catch {
      indexedHash = null;
    }
  }

  return { workingHash, currentPublicHash, publishedHash, indexedHash };
}

/** 站主发布准备：校验 preflight 门禁与 10 分钟内重入守卫，创建 PREPARED 发布单。 */
export async function prepareContentRelease(
  deps: Pick<ReleaseOpsDeps, 'files' | 'git' | 'releasesRepo'>,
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

/** 派发前事务复核：校验磁盘正本、发布单版本、线上基线与批准人，原子推进 PREPARED → COMMITTING 并落审计。 */
export async function commitReleaseDispatch(
  deps: { files: FsContentFileRepository; journal: PrismaOperationsJournal },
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

async function archivePublishedVersion(
  deps: Pick<ReleaseOpsDeps, 'articleVersions' | 'files' | 'releasesRepo' | 'log'>,
  release: ContentRelease,
  verifiedAt: string,
): Promise<void> {
  if (!deps.articleVersions) return;
  try {
    const doc = await deps.files?.get(release.target.slug);
    const trimmedNote = release.versionNote?.trim() ?? '';
    const appliedHash = deps.releasesRepo ? await deps.releasesRepo.findAppliedFileHash(release.id) : null;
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
    deps.log?.error(`版本历史写入失败 releaseId=${release.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function syncAssistantSnapshot(
  deps: Pick<ReleaseOpsDeps, 'publicSnapshots' | 'releasesRepo' | 'log'>,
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
    deps.log?.error(`问答快照同步失败 releaseId=${release.id}: ${err instanceof Error ? err.message : String(err)}`);
    return deps.releasesRepo.updateIndexState({ id: release.id, assistantIndexState: 'FAILED' });
  }
}

/** 线上版本核验（PRD A10 / C16）：必须确证目标 hash 才推进 VERIFYING → PUBLISHED。 */
export async function verifyContentRelease(
  deps: Pick<ReleaseOpsDeps, 'releasesRepo' | 'websiteVerifier' | 'articleVersions' | 'files' | 'publicSnapshots' | 'log'>,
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
    throw new ApiError('content-release-not-verifying', HttpStatus.CONFLICT, `只有待核验的发布才能核验，当前状态：${release.stage}`);
  }

  const base = resolvePublicSiteUrl(process.env.PUBLIC_SITE_URL);
  const url = `${base}/posts/${encodeURIComponent(release.target.slug)}`;
  const verification =
    preverified?.ok === true && preverified.verifiedHash === release.sourceHash
      ? preverified
      : await deps.websiteVerifier.verify(url, { slug: release.target.slug, expectedHash: release.sourceHash });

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

/** 结果不明的发布核对（PRD A3 / C18）：根据线上站点与 Git 提交事实收敛状态，严防自动重复推送。 */
export async function reconcileContentRelease(
  deps: ReleaseOpsDeps & {
    getRunning: () => RunningReleaseHandle | null;
    verifyRelease: (releaseId: string, preverified?: VerifyWebsiteDeploymentResult) => Promise<ReleaseVerificationResult>;
  },
  releaseId: string,
): Promise<ReleaseReconcileResult> {
  if (!deps.releasesRepo) throw validationError('content-release-repository-unavailable');
  const release = await deps.releasesRepo.findById(releaseId);
  if (!release) throw new ApiError('content-release-not-found', HttpStatus.NOT_FOUND, '找不到发布记录');

  const previousStage = release.stage;
  if (
    release.stage === 'COMMITTING' &&
    (deps.getRunning()?.releaseId === releaseId || (await deps.contentLock?.isLocked()))
  ) {
    return {
      releaseId: release.id,
      previousStage,
      currentStage: 'COMMITTING',
      resolved: false,
      nextAction: 'wait-run',
      details: '发布进程或工作区锁仍在运行，等待退出证明后再核对',
      verifiedHash: null,
      gitCommit: release.gitCommit,
    };
  }

  if (release.stage === 'PUBLISHED' || release.stage === 'FAILED') {
    return {
      releaseId: release.id,
      previousStage,
      currentStage: release.stage,
      resolved: true,
      nextAction: 'none',
      details:
        release.stage === 'PUBLISHED'
          ? '发布已由线上证据确证为已发布，无需核对'
          : `发布此前已失败（${release.errorCode ?? 'unknown-error'}），未发生有效推送`,
      verifiedHash: release.stage === 'PUBLISHED' ? release.verifiedHash : null,
      gitCommit: release.gitCommit,
    };
  }

  const base = resolvePublicSiteUrl(process.env.PUBLIC_SITE_URL);
  const url = `${base}/posts/${encodeURIComponent(release.target.slug)}`;
  if (deps.websiteVerifier) {
    try {
      const verification = await deps.websiteVerifier.verify(url, {
        slug: release.target.slug,
        expectedHash: release.sourceHash,
        retries: 0,
      });
      if (verification.ok === true && verification.verifiedHash === release.sourceHash) {
        if (release.stage !== 'VERIFYING') {
          await deps.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' });
        }
        const verified = await deps.verifyRelease(release.id, verification);
        return {
          releaseId: release.id,
          previousStage,
          currentStage: verified.stage,
          resolved: true,
          nextAction: 'none',
          details: '线上文章与版本证明已确证，发布成功且问答索引已同步',
          verifiedHash: verified.verifiedHash,
          gitCommit: release.gitCommit,
        };
      }
    } catch (err: unknown) {
      deps.log?.warn(`线上核验探针失败（将回落至 Git 事实判定）：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (release.stage === 'PUSHED' || release.stage === 'VERIFYING') {
    const currentStage: ContentReleaseStage =
      release.stage === 'VERIFYING'
        ? 'VERIFYING'
        : (await deps.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' })).stage;
    return {
      releaseId: release.id,
      previousStage,
      currentStage,
      resolved: false,
      nextAction: 'wait-deployment',
      details: '已确证 Git 提交存在，内容已推送或准备推送，正等待 Vercel 部署生效，严禁重复提交',
      verifiedHash: null,
      gitCommit: release.gitCommit,
    };
  }

  if (release.gitCommit) {
    if (release.stage !== 'UNKNOWN') {
      await deps.releasesRepo.updateStage({ id: release.id, stage: 'UNKNOWN' });
    }
    return {
      releaseId: release.id,
      previousStage,
      currentStage: 'UNKNOWN',
      resolved: false,
      nextAction: 'check-git-remote',
      details: '仅确证本地提交存在，尚无远端推送证据；保持结果不明且不自动重复提交',
      verifiedHash: null,
      gitCommit: release.gitCommit,
    };
  }

  if (release.stage === 'COMMITTING') {
    const snap = await deps.git?.snapshot();
    const isDirty = Boolean(
      snap?.available &&
        (snap.dirtyFiles.includes(`${release.target.slug}.md`) ||
          snap.dirtyFiles.includes(`${release.target.slug}.mdx`)),
    );
    if (isDirty) {
      const updated = await deps.releasesRepo.updateStage({
        id: release.id,
        stage: 'FAILED',
        errorCode: 'commit-interrupted',
      });
      return {
        releaseId: release.id,
        previousStage,
        currentStage: updated.stage,
        resolved: true,
        nextAction: 'none',
        details: '工作区文件未提交，原发布提交动作已中断并安全置为失败，可重新发起发布',
        verifiedHash: null,
        gitCommit: null,
      };
    }
  }

  const currentStage: ContentReleaseStage =
    release.stage === 'UNKNOWN'
      ? 'UNKNOWN'
      : (await deps.releasesRepo.updateStage({ id: release.id, stage: 'UNKNOWN' })).stage;
  return {
    releaseId: release.id,
    previousStage,
    currentStage,
    resolved: false,
    nextAction: 'check-git-remote',
    details: '无法确认 Git 推送与线上生效状态，保持 UNKNOWN 状态，请人工核查远端 Git 仓库与网络',
    verifiedHash: null,
    gitCommit: release.gitCommit,
  };
}

/** 取消发布并进行进程终止核验（C19）：已派发推送后绝不伪造"已取消且未发布"。 */
export async function cancelContentRelease(
  deps: ReleaseOpsDeps & {
    getRunning: () => RunningReleaseHandle | null;
    verifyRelease: (releaseId: string, preverified?: VerifyWebsiteDeploymentResult) => Promise<ReleaseVerificationResult>;
  },
  releaseId: string,
): Promise<ReleaseCancelResult> {
  if (!deps.releasesRepo) throw validationError('content-release-repository-unavailable');
  const release = await deps.releasesRepo.findById(releaseId);
  if (!release) throw new ApiError('content-release-not-found', HttpStatus.NOT_FOUND, '找不到发布记录');

  if (release.stage === 'PUBLISHED') {
    return { releaseId: release.id, cancelled: false, stage: release.stage, message: '发布已由线上确证为已发布，无法取消' };
  }
  if (release.stage === 'FAILED') {
    return { releaseId: release.id, cancelled: false, stage: release.stage, message: '发布已处于失败终态，无需取消' };
  }
  if (release.stage === 'PREPARED') {
    const updated = await deps.releasesRepo.updateStage({
      id: release.id,
      stage: 'FAILED',
      errorCode: 'cancelled-before-dispatch',
    });
    return { releaseId: release.id, cancelled: true, stage: updated.stage, message: '发布尚未派发，已取消' };
  }

  const running = deps.getRunning();
  if (running?.releaseId === release.id) running.abortController?.abort();

  if (release.stage === 'COMMITTING') {
    const updated = await deps.releasesRepo
      .updateStage({ id: release.id, stage: 'UNKNOWN', errorCode: 'cancel-outcome-unknown' })
      .catch(async () => (await deps.releasesRepo!.findById(release.id))!);
    return {
      releaseId: release.id,
      cancelled: false,
      stage: updated.stage,
      message: '已请求停止；推送结果仍需核对，不能据此断言未发布',
    };
  }

  const reconciled = await reconcileContentRelease(deps, release.id);
  if (reconciled.currentStage === 'PUBLISHED') {
    return {
      releaseId: release.id,
      cancelled: false,
      stage: reconciled.currentStage,
      message: '发布已派发并在生产环境生效，无法取消，已确证为已发布',
    };
  }
  return {
    releaseId: release.id,
    cancelled: false,
    stage: reconciled.currentStage,
    message: `发布已推送到远端，无法直接取消；当前状态：${reconciled.currentStage}，需等待部署核对结果`,
  };
}
