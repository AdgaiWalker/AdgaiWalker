import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { publicManifest, type PublicSnapshotSource } from '@walker/shared';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';
import {
  FakeWebsiteVerifier,
  createStubGitStatus,
  seedPreparedRelease,
  setupContentReleaseHarness,
  sha256,
} from './content-release.test-harness';

const SITE = 'https://snapshot-sync-test.example';
const SLUG = 'c17-sync-post';

const verifier = new FakeWebsiteVerifier();
let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;
let publicSnapshots: FsPublicSnapshotRepository;

function createSourceDoc(slug: string, bodyText: string): PublicSnapshotSource {
  return {
    slug, title: '同步文章测试', updated: '2026-09-25', summary: '文章摘要测试',
    body: bodyText, type: 'knowledge', visibility: 'public', published: true,
    aiUsePolicy: { readable: true, citable: true },
  };
}

async function makeReleaseAtVerifying(targetSlug: string, sourceHash: string, baseHash: string): Promise<string> {
  const release = await seedPreparedRelease(
    { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
    { slug: targetSlug, baseHash, sourceHash, prefix: 'c17' },
  );
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'COMMITTING' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'PUSHED', gitCommit: 'head-c17' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' });
  return release.id;
}

describe('C17 发布后问答快照切换（Kernel 集成测试）', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c17-',
      withSnapshotDir: true,
      git: createStubGitStatus({ headCommit: 'head-c17' }),
      verifier,
    });
    process.env.PUBLIC_SITE_URL = SITE;
    await fs.writeFile(
      path.join(ctx.contentDir, `${SLUG}.md`),
      '---\ntitle: 本地工作区最新草稿\n---\n这里是未发布的本地私有草稿正文。\n',
      'utf8',
    );
    publicSnapshots = ctx.moduleRef.get(FsPublicSnapshotRepository);
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.contentRelease.deleteMany({ where: { targetSlug: { startsWith: 'c17-' } } });
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c17-' } } });
      await db.authorizationGrant.deleteMany({ where: { id: { startsWith: 'c17-' } } });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('较新的失败发布单不遮蔽最近一次已确证的网页版本', async () => {
    const slug = 'c17-version-post';
    const publishedHash = '1'.repeat(64);
    const publishedId = await makeReleaseAtVerifying(slug, publishedHash, '0'.repeat(64));
    await ctx.releasesRepo.updateStage({ id: publishedId, stage: 'PUBLISHED', verifiedHash: publishedHash, verifiedAt: new Date().toISOString() });
    const failedId = await makeReleaseAtVerifying(slug, '2'.repeat(64), publishedHash);
    await ctx.releasesRepo.updateStage({ id: failedId, stage: 'FAILED', errorCode: 'test-failure' });

    expect((await ctx.service.getVersionSnapshot(slug)).publishedHash).toBe(publishedHash);
  });

  it('上线核验成功后自动导入线上 manifest 并切换问答快照指针（SYNCED）', async () => {
    const newDoc = createSourceDoc(SLUG, '已核验并在 Vercel 上线的正文内容 V2');
    const newManifest = publicManifest([newDoc], sha256);
    const targetHash = newManifest.items[0]!.hash;
    const releaseId = await makeReleaseAtVerifying(SLUG, targetHash, 'a'.repeat(64));

    verifier.result = { ok: true, verifiedHash: targetHash, htmlMatched: true, manifestMatched: true };
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.includes('public-manifest.json')
        ? ({ ok: true, status: 200, json: async () => newManifest } as unknown as Response)
        : ({ ok: false, status: 404 } as unknown as Response),
    ));

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome).toMatchObject({
      verified: true, stage: 'PUBLISHED', assistantIndexState: 'SYNCED',
      publishedSnapshotId: newManifest.collectionHash, reason: null,
    });

    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored).toMatchObject({ stage: 'PUBLISHED', assistantIndexState: 'SYNCED', publishedSnapshotId: newManifest.collectionHash });

    const active = await publicSnapshots.readActive();
    expect(active.collectionHash).toBe(newManifest.collectionHash);
    expect(active.items[0]?.hash).toBe(targetHash);
    expect(active.items[0]?.body).toBe('已核验并在 Vercel 上线的正文内容 V2');
    expect(active.items[0]?.body).not.toContain('这里是未发布的本地私有草稿正文');

    const versions = await ctx.service.getVersionSnapshot(SLUG);
    expect(versions.publishedHash).toBe(targetHash);
    expect(versions.indexedHash).toBe(targetHash);
  });

  it('网页已上线但问答快照同步失败时：保留 PUBLISHED 与 FAILED，且旧快照可用', async () => {
    const oldDoc = createSourceDoc(SLUG, '历史版本已核验快照 V1');
    const oldManifest = publicManifest([oldDoc], sha256);
    await publicSnapshots.publish(oldManifest);
    expect((await publicSnapshots.readActive()).collectionHash).toBe(oldManifest.collectionHash);

    const nextTargetHash = 'c'.repeat(64);
    const releaseId = await makeReleaseAtVerifying(SLUG, nextTargetHash, oldManifest.items[0]!.hash);
    verifier.result = { ok: true, verifiedHash: nextTargetHash, htmlMatched: true, manifestMatched: true };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => 'Internal Server Error' } as unknown as Response)));

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome).toMatchObject({ verified: true, stage: 'PUBLISHED', assistantIndexState: 'FAILED', reason: 'assistant-index-sync-failed' });
    expect(await ctx.releasesRepo.findById(releaseId)).toMatchObject({ stage: 'PUBLISHED', assistantIndexState: 'FAILED' });

    const currentActive = await publicSnapshots.readActive();
    expect(currentActive.collectionHash).toBe(oldManifest.collectionHash);
    expect(currentActive.items[0]?.body).toBe('历史版本已核验快照 V1');

    const versions = await ctx.service.getVersionSnapshot(SLUG);
    expect(versions.publishedHash).toBe(nextTargetHash);
    expect(versions.indexedHash).toBe(oldManifest.items[0]!.hash);
  });

  it('线上 manifest 缺少目标版本或 hash 不匹配时拒绝切换快照，如实记 FAILED', async () => {
    const wrongManifest = publicManifest([createSourceDoc(SLUG, '不同的正文内容')], sha256);
    const expectedHash = 'd'.repeat(64);
    const releaseId = await makeReleaseAtVerifying(SLUG, expectedHash, 'a'.repeat(64));
    verifier.result = { ok: true, verifiedHash: expectedHash, htmlMatched: true };

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => wrongManifest } as unknown as Response)));

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome.stage).toBe('PUBLISHED');
    expect(outcome.assistantIndexState).toBe('FAILED');
    expect((await ctx.releasesRepo.findById(releaseId))?.assistantIndexState).toBe('FAILED');
  });
});
