import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import { ContentAdminService } from '../content-admin/content-admin.service';
import {
  FakeWebsiteVerifier,
  createStubGitStatus,
  seedPreparedRelease,
  setupContentReleaseHarness,
  sha256,
} from './content-release.test-harness';

const SITE = 'https://versions-test.example';
const SLUG = 'avh-post';
const BASE_HASH = 'a'.repeat(64);
const HASH_V1 = 'b'.repeat(64);
const HASH_V2 = 'c'.repeat(64);

const verifier = new FakeWebsiteVerifier();
let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;
let adminService: ContentAdminService;
let versionStore: FsArticleVersionStore;

async function makeReleaseAtVerifying(sourceHash: string, note: string, appliedFileHash?: string): Promise<string> {
  const release = await seedPreparedRelease(
    { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
    { slug: SLUG, baseHash: BASE_HASH, sourceHash, appliedFileHash, versionNote: note, prefix: 'avh' },
  );
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'COMMITTING' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'PUSHED', gitCommit: 'head-avh' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' });
  return release.id;
}

describe('文章版本历史（公开演进史）端到端', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-avh-',
      siteOrigin: SITE,
      withVersionsDir: true,
      git: createStubGitStatus({ headCommit: 'head-avh' }),
      verifier,
    });
    process.env.PUBLIC_SITE_URL = SITE;
    adminService = ctx.moduleRef.get(ContentAdminService);
    versionStore = ctx.moduleRef.get(FsArticleVersionStore);
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.contentRelease.deleteMany({ where: { targetSlug: SLUG } });
      await db.contentChange.deleteMany({ where: { targetSlug: SLUG } });
      await db.authorizationGrant.deleteMany({ where: { id: { startsWith: 'avh-' } } });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  it('发布确证 → 版本落库 → 后台列表/详情/diff 闭环；同内容不建版本', async () => {
    const bodyV1 = '---\ntitle: 版本史\n---\n第一版正文\n';
    await fs.writeFile(path.join(ctx.contentDir, `${SLUG}.md`), bodyV1, 'utf8');
    verifier.result = { ok: true, verifiedHash: HASH_V1, htmlMatched: true, manifestMatched: true };
    const rel1 = await makeReleaseAtVerifying(HASH_V1, '首版发布', sha256(bodyV1));
    const out1 = await ctx.service.verify(rel1);
    expect(out1.stage).toBe('PUBLISHED');

    const index1 = await versionStore.readIndex(SLUG);
    expect(index1?.versions).toHaveLength(1);
    expect(index1?.versions[0]?.version).toBe(1);
    expect(index1?.versions[0]?.note).toBe('首版发布');
    expect(index1?.versions[0]?.releaseId).toBe(rel1);

    const bodyV2 = '---\ntitle: 版本史\n---\n第二版正文，改了\n';
    await fs.writeFile(path.join(ctx.contentDir, `${SLUG}.md`), bodyV2, 'utf8');
    verifier.result = { ok: true, verifiedHash: HASH_V2, htmlMatched: true, manifestMatched: true };
    const rel2 = await makeReleaseAtVerifying(HASH_V2, '更新数据', sha256(bodyV2));
    expect((await ctx.service.verify(rel2)).stage).toBe('PUBLISHED');

    const history = await adminService.listVersions(SLUG);
    expect(history.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(history.versions[0]?.note).toBe('更新数据');

    expect((await adminService.getVersion(SLUG, 1)).body).toBe(bodyV1);
    expect((await adminService.getVersion(SLUG, 2)).body).toBe(bodyV2);

    const diff = await adminService.diffVersions(SLUG, 1, 2);
    expect(diff.diff.hasChanges).toBe(true);
    expect(diff.diff.addedCount).toBeGreaterThan(0);

    expect((await ctx.service.verify(rel2)).stage).toBe('PUBLISHED');
    const indexAfter = await versionStore.readIndex(SLUG);
    expect(indexAfter?.versions).toHaveLength(2);
    expect(await versionStore.readBody(indexAfter!.versions[0]!.contentHash)).toBe(bodyV1);
  });

  it('正文漂移红线：批准后文件又被动过（appliedHash ≠ 当前文件）时，拒绝把草稿记成已发布版本', async () => {
    const driftSlug = 'avh-drift-post';
    await fs.writeFile(path.join(ctx.contentDir, `${driftSlug}.md`), '---\ntitle: 漂移\n---\n批准后又改的新草稿（未上线）\n', 'utf8');
    const appliedHash = 'd'.repeat(64);
    const release = await seedPreparedRelease(
      { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
      { slug: driftSlug, baseHash: BASE_HASH, sourceHash: appliedHash, appliedFileHash: appliedHash, versionNote: '漂移测试', prefix: 'avh' },
    );
    await ctx.releasesRepo.updateStage({ id: release.id, stage: 'COMMITTING' });
    await ctx.releasesRepo.updateStage({ id: release.id, stage: 'PUSHED', gitCommit: 'head-avh' });
    await ctx.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' });

    verifier.result = { ok: true, verifiedHash: appliedHash, htmlMatched: true, manifestMatched: true };
    const outcome = await ctx.service.verify(release.id);
    expect(outcome.stage).toBe('PUBLISHED');
    expect(await versionStore.readIndex(driftSlug)).toBeNull();

    await ctx.db().contentRelease.deleteMany({ where: { targetSlug: driftSlug } });
    await ctx.db().contentChange.deleteMany({ where: { targetSlug: driftSlug } });
  });
});
