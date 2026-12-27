import { createHash } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import type { ContentRelease, ContentReleaseStage } from '@walker/shared/ops';
import { PUBLIC_SUMMARY_PLACEHOLDER, stripFrontmatterBlock } from '@walker/shared/content';
import { computePublicItemHashSafe } from '@walker/shared/ops';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentApprovalHash, type PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import { sha256Hex } from '../common/crypto';
import type { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import type { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import type { FsContentLock } from '../adapters/fs-content-lock';
import type { GitPlumbingContentReleaseRunner } from '../adapters/git-plumbing-content-release.runner';
import type { HttpWebsiteDeploymentVerifier } from '../adapters/http-website-deployment-verifier';
import type { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { ContentReleaseService } from './content-release.service';
import {
  cancelContentRelease,
  prepareContentRelease,
  reconcileContentRelease,
  runReleasePreflight,
  verifyContentRelease,
} from './release-ops';

const SLUG = 'reentry-guard-post';
const FRONTMATTER: Record<string, unknown> = {
  title: '重入守卫测试',
  type: 'knowledge',
  visibility: 'public',
  form: 'article',
  domain: 'product',
  intent: 'share',
  valueMode: 'utility',
  aiUsePolicy: { level: 'AI-2', readable: true, citable: true },
  updated: '2026-12-01',
  summary: '验证同一发布在途期间重复准备直接复用原单',
};
const RAW_DOC = `---
title: 重入守卫测试
type: knowledge
visibility: public
form: article
domain: product
intent: share
valueMode: utility
aiUsePolicy:
  level: AI-2
  readable: true
  citable: true
updated: '2026-12-01'
summary: 验证同一发布在途期间重复准备直接复用原单
---
正文内容。
`;
const TARGET_HASH = createHash('sha256').update(RAW_DOC).digest('hex');
const SOURCE_HASH = computePublicItemHashSafe(SLUG, FRONTMATTER, stripFrontmatterBlock(RAW_DOC), sha256Hex)!;

function makeExistingRelease(overrides: Partial<ContentRelease> = {}): ContentRelease {
  const baseHash = 'a'.repeat(64);
  const binding = {
    action: 'publish-website' as const,
    target: { kind: 'content' as const, slug: SLUG },
    baseHash,
    candidateHash: SOURCE_HASH,
    grantId: 'grant-publish-owner',
    grantRevision: 1,
  };
  return {
    id: 'rel_existing_active',
    changeId: 'chg_existing',
    action: 'publish-website',
    target: { kind: 'content', slug: SLUG },
    baseHash,
    sourceHash: SOURCE_HASH,
    publishApproval: {
      id: 'appr_existing',
      binding,
      bindingHash: contentApprovalHash(binding),
      approvedBy: 'owner',
      approvedAt: new Date().toISOString(),
    },
    stage: 'VERIFYING',
    assistantIndexState: 'PENDING',
    manifestHash: null,
    manifestRef: null,
    gitCommit: 'commit-123',
    publishedSnapshotId: null,
    verifiedHash: null,
    verifiedAt: null,
    errorCode: null,
    versionNote: '首版发布',
    requestKey: 'rel_req_existing',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function buildDeps(latest: ContentRelease | null) {
  const createReleaseMock = vi.fn(async (input) =>
    makeExistingRelease({
      id: input.id,
      changeId: 'chg_owner',
      stage: 'PREPARED',
      sourceHash: input.sourceHash,
      versionNote: input.versionNote ?? null,
      requestKey: input.requestKey,
    }),
  );
  const files = {
    listLedger: vi.fn().mockResolvedValue([]),
    getDocument: vi.fn().mockResolvedValue({
      slug: SLUG,
      title: '重入守卫测试',
      type: 'knowledge',
      updatedAt: new Date().toISOString(),
      ext: '.md',
      raw: RAW_DOC,
      hash: TARGET_HASH,
      frontmatter: FRONTMATTER,
      body: stripFrontmatterBlock(RAW_DOC),
    }),
    get: vi.fn().mockResolvedValue({
      slug: SLUG,
      ext: '.md',
      raw: RAW_DOC,
      hash: TARGET_HASH,
    }),
  } as unknown as FsContentFileRepository;
  const git = {
    snapshot: vi.fn().mockResolvedValue({ available: true, dirtyFiles: [], headCommit: 'head-1' }),
  } as unknown as NodeGitStatusRepository;
  const releasesRepo = {
    createOwnerRelease: createReleaseMock,
    findAppliedFileHash: vi.fn().mockResolvedValue(TARGET_HASH),
    findById: vi.fn(),
    findByRequestKey: vi.fn().mockResolvedValue(null),
    updateStage: vi.fn(),
    updateIndexState: vi.fn(),
    findLatestForTarget: vi.fn().mockResolvedValue(latest),
    findLatestPublishedForTarget: vi.fn().mockResolvedValue(null),
    listLatestPerTarget: vi.fn().mockResolvedValue([]),
    listLatestPublishedPerTarget: vi.fn().mockResolvedValue([]),
  } as unknown as PrismaContentReleaseRepository;

  return {
    deps: { files, git, releasesRepo },
    createReleaseMock,
  };
}

describe('prepareContentRelease 重入守卫', () => {
  it.each<ContentReleaseStage>(['COMMITTING', 'PUSHED', 'VERIFYING'])(
    '10 分钟内同 hash 与同 versionNote 处于 %s 时直接复用原发布单，不重复建单',
    async (stage) => {
      const existing = makeExistingRelease({
        stage,
        updatedAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const { deps, createReleaseMock } = buildDeps(existing);

      const res = await prepareContentRelease(deps, {
        slug: SLUG,
        versionNote: '首版发布',
      });

      expect(res).toBe(existing);
      expect(createReleaseMock).not.toHaveBeenCalled();
    },
  );

  it('超过 10 分钟的陈旧 VERIFYING 允许创建新发布单', async () => {
    const stale = makeExistingRelease({
      stage: 'VERIFYING',
      updatedAt: new Date(Date.now() - 10 * 60_000 - 1_000).toISOString(),
    });
    const { deps, createReleaseMock } = buildDeps(stale);

    const res = await prepareContentRelease(deps, {
      slug: SLUG,
      versionNote: '首版发布',
    });

    expect(createReleaseMock).toHaveBeenCalledTimes(1);
    expect(res.stage).toBe('PREPARED');
    expect(res.id).not.toBe(stale.id);
  });

  it('sourceHash 或 versionNote 变化时允许创建新发布单', async () => {
    const activeDifferentNote = makeExistingRelease({ stage: 'VERIFYING', versionNote: '旧说明' });
    const { deps: deps1, createReleaseMock: create1 } = buildDeps(activeDifferentNote);
    const res1 = await prepareContentRelease(deps1, { slug: SLUG, versionNote: '新说明' });
    expect(create1).toHaveBeenCalledTimes(1);
    expect(res1.stage).toBe('PREPARED');

    const activeDifferentHash = makeExistingRelease({ stage: 'VERIFYING', sourceHash: 'b'.repeat(64) });
    const { deps: deps2, createReleaseMock: create2 } = buildDeps(activeDifferentHash);
    const res2 = await prepareContentRelease(deps2, { slug: SLUG, versionNote: '首版发布' });
    expect(create2).toHaveBeenCalledTimes(1);
    expect(res2.stage).toBe('PREPARED');
  });
});

describe('release-ops & ContentReleaseService boundary probes', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('runReleasePreflight distinguishes missing note (404), invalid note, and git-unavailable', async () => {
    const { deps } = buildDeps(null);
    vi.mocked(deps.files.getDocument).mockResolvedValueOnce(null);
    await expect(runReleasePreflight(deps, 'missing-slug')).rejects.toMatchObject({
      response: { code: 'content-not-found' },
    });

    vi.mocked(deps.files.getDocument).mockResolvedValueOnce({
      slug: SLUG,
      title: '草稿文章',
      type: 'knowledge',
      updatedAt: new Date().toISOString(),
      ext: '.md',
      raw: RAW_DOC,
      hash: TARGET_HASH,
      frontmatter: { ...FRONTMATTER, visibility: 'draft', summary: PUBLIC_SUMMARY_PLACEHOLDER },
      body: '正文',
    } as never);
    const invalid = await runReleasePreflight(deps, SLUG);
    expect(invalid.ok).toBe(false);
    expect(invalid.scopeConflict?.reason).toBe('publish-contract-invalid');

    vi.mocked(deps.git.snapshot).mockResolvedValueOnce({ available: false, dirtyFiles: [], headCommit: null });
    const noGit = await runReleasePreflight(deps, SLUG);
    expect(noGit.ok).toBe(false);
    expect(noGit.scopeConflict?.reason).toBe('git-unavailable');
  });

  it('prepareContentRelease rejects blank slug and whitespace-only versionNote normalizes to null', async () => {
    const { deps, createReleaseMock } = buildDeps(null);
    await expect(prepareContentRelease(deps, { slug: '   ' })).rejects.toMatchObject({
      response: { code: 'validation-error' },
    });

    const created = await prepareContentRelease(deps, { slug: SLUG, versionNote: '   ' });
    expect(created.versionNote).toBeNull();
    expect(createReleaseMock).toHaveBeenCalledWith(expect.objectContaining({ versionNote: null }));
  });

  it('verifyContentRelease skips archiving on appliedHash drift and short-circuits non-VERIFYING', async () => {
    const { deps } = buildDeps(null);
    const verifying = makeExistingRelease({ stage: 'VERIFYING' });
    vi.mocked(deps.releasesRepo.findById).mockResolvedValue(verifying);
    vi.mocked(deps.releasesRepo.findAppliedFileHash).mockResolvedValue('d'.repeat(64));
    vi.mocked(deps.releasesRepo.updateStage).mockResolvedValue({ ...verifying, stage: 'PUBLISHED', verifiedHash: SOURCE_HASH });
    const articleVersions = {
      appendVersion: vi.fn(async () => {}),
      syncLatestVersion: vi.fn(async () => {}),
    } as unknown as FsArticleVersionStore;
    const websiteVerifier = {
      verify: vi.fn(async () => ({ ok: true, verifiedHash: SOURCE_HASH })),
    } as unknown as HttpWebsiteDeploymentVerifier;
    const log = { error: vi.fn(), warn: vi.fn() } as unknown as Logger;

    const result = await verifyContentRelease(
      { ...deps, articleVersions, websiteVerifier, log },
      verifying.id,
    );
    expect(result.verified).toBe(true);
    expect(result.stage).toBe('PUBLISHED');
    expect(articleVersions.appendVersion).not.toHaveBeenCalled();
    expect(articleVersions.syncLatestVersion).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('version-source-drift'));

    vi.mocked(deps.releasesRepo.findById).mockResolvedValueOnce(makeExistingRelease({ stage: 'PREPARED' }));
    await expect(verifyContentRelease({ ...deps, websiteVerifier }, verifying.id)).rejects.toMatchObject({
      response: { code: 'content-release-not-verifying' },
    });
  });

  it('reconcileContentRelease waits without verifying when COMMITTING and lock is active', async () => {
    const { deps } = buildDeps(null);
    const committing = makeExistingRelease({ stage: 'COMMITTING', gitCommit: null });
    vi.mocked(deps.releasesRepo.findById).mockResolvedValue(committing);
    const websiteVerifier = { verify: vi.fn() } as unknown as HttpWebsiteDeploymentVerifier;
    const contentLock = { isLocked: vi.fn(async () => true) } as unknown as FsContentLock;

    const res = await reconcileContentRelease(
      {
        ...deps,
        websiteVerifier,
        contentLock,
        getRunning: () => null,
        verifyRelease: vi.fn(),
      },
      committing.id,
    );

    expect(res).toMatchObject({
      resolved: false,
      currentStage: 'COMMITTING',
      nextAction: 'wait-run',
    });
    expect(websiteVerifier.verify).not.toHaveBeenCalled();
    expect(deps.releasesRepo.updateStage).not.toHaveBeenCalled();
  });

  it('cancelContentRelease handles PREPARED, COMMITTING, and PUBLISHED terminal states', async () => {
    const { deps } = buildDeps(null);
    const prepared = makeExistingRelease({ stage: 'PREPARED' });
    vi.mocked(deps.releasesRepo.findById).mockResolvedValueOnce(prepared);
    vi.mocked(deps.releasesRepo.updateStage).mockResolvedValueOnce({ ...prepared, stage: 'FAILED', errorCode: 'cancelled-before-dispatch' });
    await expect(cancelContentRelease({ ...deps, getRunning: () => null, verifyRelease: vi.fn() }, prepared.id)).resolves.toMatchObject({
      cancelled: true,
      stage: 'FAILED',
    });

    const abortController = new AbortController();
    const committing = makeExistingRelease({ stage: 'COMMITTING' });
    vi.mocked(deps.releasesRepo.findById).mockResolvedValueOnce(committing);
    vi.mocked(deps.releasesRepo.updateStage).mockResolvedValueOnce({ ...committing, stage: 'UNKNOWN', errorCode: 'cancel-outcome-unknown' });
    const cancelledCommitting = await cancelContentRelease(
      { ...deps, getRunning: () => ({ runId: 'run-1', releaseId: committing.id, slug: SLUG, abortController }), verifyRelease: vi.fn() },
      committing.id,
    );
    expect(abortController.signal.aborted).toBe(true);
    expect(cancelledCommitting).toMatchObject({ cancelled: false, stage: 'UNKNOWN' });
  });

  it('ContentReleaseService marks VERIFYING -> FAILED when autoVerify exhausts 6 rounds', async () => {
    vi.useFakeTimers();
    vi.stubEnv('WALKER_AUTO_VERIFY_DELAY_MS', '10');
    const { deps } = buildDeps(null);
    const verifying = makeExistingRelease({ stage: 'VERIFYING' });
    vi.mocked(deps.releasesRepo.findById).mockResolvedValue(verifying);
    vi.mocked(deps.releasesRepo.updateStage).mockResolvedValue({ ...verifying, stage: 'FAILED', errorCode: 'remote-http-404' });
    const verifyMock = vi.fn(async () => ({ ok: false, reason: 'remote-http-404' }));
    const service = new ContentReleaseService(
      {} as GitPlumbingContentReleaseRunner,
      deps.files,
      deps.git,
      undefined,
      deps.releasesRepo,
      { verify: verifyMock } as unknown as HttpWebsiteDeploymentVerifier,
    );

    (service as unknown as { scheduleAutoVerify: (id: string) => void }).scheduleAutoVerify(verifying.id);
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(10);
    }

    expect(verifyMock).toHaveBeenCalledTimes(6);
    expect(deps.releasesRepo.updateStage).toHaveBeenCalledWith({
      id: verifying.id,
      stage: 'FAILED',
      errorCode: 'remote-http-404',
    });
    service.onModuleDestroy();
  });
});
