import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FakeWebsiteVerifier,
  StubReleaseRunner,
  createStubGitStatus,
  seedPreparedRelease,
  setupContentReleaseHarness,
} from './content-release.test-harness';

const SITE = 'https://cancel-test.example';
const SLUG = 'c19-cancel-post';
const SOURCE_HASH = 'c'.repeat(64);
const BASE_HASH = 'b'.repeat(64);

const runner = new StubReleaseRunner();
const verifier = new FakeWebsiteVerifier();
verifier.result = { ok: false, reason: 'remote-http-404' };

let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

async function makeFixtureRelease(stage: 'COMMITTING' | 'PUSHED' | 'VERIFYING' | 'UNKNOWN', gitCommit?: string | null): Promise<string> {
  const release = await seedPreparedRelease(
    { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
    { slug: SLUG, baseHash: BASE_HASH, sourceHash: SOURCE_HASH, prefix: 'c19' },
  );
  await ctx.db().contentRelease.update({
    where: { id: release.id },
    data: { stage, gitCommit: gitCommit ?? null },
  });
  return release.id;
}

describe('C19 发布脚本的进程树终止核验（Kernel 集成测试）', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c19-',
      git: createStubGitStatus({ headCommit: 'head-c19', hasCommit: false }),
      runner,
      verifier,
    });
    process.env.PUBLIC_SITE_URL = SITE;
    await fs.writeFile(path.join(ctx.contentDir, `${SLUG}.md`), '---\ntitle: x\n---\nbody\n', 'utf8');
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.contentRelease.deleteMany({ where: { targetSlug: { startsWith: 'c19-' } } });
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c19-' } } });
      await db.authorizationGrant.deleteMany({ where: { id: { startsWith: 'c19-' } } });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  afterEach(() => {
    runner.reset();
    verifier.result = { ok: false, reason: 'remote-http-404' };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('COMMITTING 可能已进入推送，取消后保持 UNKNOWN 等待事实核对', async () => {
    const releaseId = await makeFixtureRelease('COMMITTING', null);
    const cancelRes = await ctx.service.cancel(releaseId);

    expect(cancelRes.cancelled).toBe(false);
    expect(cancelRes.stage).toBe('UNKNOWN');
    expect(cancelRes.message).toContain('核对');
    expect((await ctx.releasesRepo.findById(releaseId))?.stage).toBe('UNKNOWN');
  });

  it('push 已派发（PUSHED / VERIFYING）时请求停止：绝不能标为“取消且未发布”，转为核对实际效果', async () => {
    const releaseId = await makeFixtureRelease('PUSHED', 'commit-already-pushed-c19');
    verifier.result = { ok: false, reason: 'remote-http-404' };

    const cancelRes = await ctx.service.cancel(releaseId);

    expect(cancelRes.cancelled).toBe(false);
    expect(cancelRes.stage).toBe('VERIFYING');
    expect(cancelRes.message).toContain('无法直接取消');
    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored?.stage).toBe('VERIFYING');
    expect(stored?.stage).not.toBe('FAILED');
  });

  it('push 已派发且线上已被确证上线：请求停止核对确证为 PUBLISHED', async () => {
    const releaseId = await makeFixtureRelease('PUSHED', 'commit-already-pushed-c19');
    verifier.result = { ok: true, verifiedHash: SOURCE_HASH, htmlMatched: true };

    const cancelRes = await ctx.service.cancel(releaseId);

    expect(cancelRes.cancelled).toBe(false);
    expect(cancelRes.stage).toBe('PUBLISHED');
    expect(cancelRes.message).toContain('已确证为已发布');
    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored?.stage).toBe('PUBLISHED');
    expect(stored?.verifiedHash).toBe(SOURCE_HASH);
  });
});
