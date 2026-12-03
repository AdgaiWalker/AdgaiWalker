import { createHash } from 'node:crypto';
import type { ContentRelease, ContentReleaseStage } from '@walker/shared';
import { computePublicItemHashSafe, stripFrontmatterBlock } from '@walker/shared';
import { describe, expect, it, vi } from 'vitest';
import { contentApprovalHash } from '../adapters/content-approval.persistence';
import { sha256Hex } from '../common/crypto';
import type { PrismaContentChangeRepository } from '../adapters/prisma-content-change.repository';
import type { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import type { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import type { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { OWNER_PUBLISH_GRANT_ID, prepareContentRelease } from './release-preparation';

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
    grantId: OWNER_PUBLISH_GRANT_ID,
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
      changeId: input.changeId,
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
    createOnce: createReleaseMock,
    findById: vi.fn(),
    findByRequestKey: vi.fn().mockResolvedValue(null),
    updateStage: vi.fn(),
    updateIndexState: vi.fn(),
    findLatestForTarget: vi.fn().mockResolvedValue(latest),
    findLatestPublishedForTarget: vi.fn().mockResolvedValue(null),
    listLatestPerTarget: vi.fn().mockResolvedValue([]),
    listLatestPublishedPerTarget: vi.fn().mockResolvedValue([]),
  } as unknown as PrismaContentReleaseRepository;
  const changesRepo = {
    ensureApplied: vi.fn().mockResolvedValue({
      id: 'chg_applied',
      state: 'APPLIED',
      appliedHash: TARGET_HASH,
      baseHash: 'a'.repeat(64),
    }),
    findById: vi.fn(),
  } as unknown as PrismaContentChangeRepository;

  return {
    deps: { files, git, releasesRepo, changesRepo },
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
