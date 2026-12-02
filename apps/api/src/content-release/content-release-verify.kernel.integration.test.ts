import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VerifyWebsiteDeploymentResult } from '../adapters/http-website-deployment-verifier';
import {
  FakeWebsiteVerifier,
  createStubGitStatus,
  seedPreparedRelease,
  setupContentReleaseHarness,
} from './content-release.test-harness';

const SITE = 'https://verify-test.example';
const SLUG = 'c16-verify-post';
const SOURCE_HASH = 'b'.repeat(64);
const BASE_HASH = 'a'.repeat(64);

class ResettableVerifier extends FakeWebsiteVerifier {
  reset(next: VerifyWebsiteDeploymentResult = { ok: false, reason: 'not-mocked' }) {
    this.calls = [];
    this.result = next;
  }
}

const verifier = new ResettableVerifier();
let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

async function makeReleaseAtVerifying(): Promise<string> {
  const release = await seedPreparedRelease(
    { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
    { slug: SLUG, baseHash: BASE_HASH, sourceHash: SOURCE_HASH, prefix: 'c16' },
  );
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'COMMITTING' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'PUSHED', gitCommit: 'head-c16' });
  await ctx.releasesRepo.updateStage({ id: release.id, stage: 'VERIFYING' });
  return release.id;
}

describe('C16 线上版本核验器', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c16-',
      git: createStubGitStatus({ headCommit: 'head-c16' }),
      verifier,
    });
    process.env.PUBLIC_SITE_URL = SITE;
    await fs.writeFile(path.join(ctx.contentDir, `${SLUG}.md`), '---\ntitle: x\n---\nbody\n', 'utf8');
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.contentRelease.deleteMany({ where: { targetSlug: { startsWith: 'c16-' } } });
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c16-' } } });
      await db.authorizationGrant.deleteMany({ where: { id: { startsWith: 'c16-' } } });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  it('只有线上确认到目标 hash 才完成网页阶段（VERIFYING → PUBLISHED）', async () => {
    const releaseId = await makeReleaseAtVerifying();
    verifier.reset({ ok: true, verifiedHash: SOURCE_HASH, htmlMatched: true, manifestMatched: true });

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome.verified).toBe(true);
    expect(outcome.stage).toBe('PUBLISHED');

    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored?.stage).toBe('PUBLISHED');
    expect(stored?.verifiedHash).toBe(SOURCE_HASH);
    expect(stored?.verifiedAt).toBeTruthy();

    expect(verifier.calls).toHaveLength(1);
    expect(verifier.calls[0]?.url).toBe(`${SITE}/posts/${SLUG}`);
    expect(verifier.calls[0]?.expected.expectedHash).toBe(SOURCE_HASH);
    expect(verifier.calls[0]?.expected.slug).toBe(SLUG);
  });

  it('同标题旧正文（线上 content-hash 不符）绝不能记 PUBLISHED', async () => {
    const releaseId = await makeReleaseAtVerifying();
    verifier.reset({
      ok: false, verifiedHash: 'c'.repeat(64), htmlMatched: false,
      reason: 'html-hash-mismatch: expected bbbb, observed cccc',
    });

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome.verified).toBe(false);
    expect(outcome.reason).toContain('html-hash-mismatch');
    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored?.stage).toBe('VERIFYING');
    expect(stored?.verifiedHash ?? null).toBeNull();
    expect(stored?.verifiedAt ?? null).toBeNull();
  });

  it('线上未部署 / 404 失败部署不能记 PUBLISHED', async () => {
    const releaseId = await makeReleaseAtVerifying();
    verifier.reset({ ok: false, reason: 'remote-http-404' });

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome.verified).toBe(false);
    expect(outcome.reason).toBe('remote-http-404');
    expect((await ctx.releasesRepo.findById(releaseId))?.stage).toBe('VERIFYING');
  });

  it('即使网页可达，缺少目标 hash 证据也不得放行为已发布', async () => {
    const releaseId = await makeReleaseAtVerifying();
    verifier.reset({ ok: true, verifiedHash: null });

    const outcome = await ctx.service.verify(releaseId);
    expect(outcome.verified).toBe(false);
    expect((await ctx.releasesRepo.findById(releaseId))?.stage).toBe('VERIFYING');
  });

  it('重复核验幂等：已 PUBLISHED 不再重复请求线上', async () => {
    const releaseId = await makeReleaseAtVerifying();
    verifier.reset({ ok: true, verifiedHash: SOURCE_HASH });
    expect((await ctx.service.verify(releaseId)).stage).toBe('PUBLISHED');

    verifier.reset({ ok: false, reason: 'remote-http-500' });
    const second = await ctx.service.verify(releaseId);
    expect(second.stage).toBe('PUBLISHED');
    expect(second.verified).toBe(true);
    expect(verifier.calls).toHaveLength(0);
  });

  it('非 VERIFYING 状态的发布不得直接核验为已发布', async () => {
    const releaseId = await makeReleaseAtVerifying();
    await ctx.releasesRepo.updateStage({ id: releaseId, stage: 'FAILED', errorCode: 'release-failed' });

    await expect(ctx.service.verify(releaseId)).rejects.toMatchObject({
      response: { code: 'content-release-not-verifying' },
    });
  });

  it('后台自动核验退避 6 轮耗尽仍 404 时，收敛为 FAILED 并持久化 errorCode，绝不永久停在 VERIFYING', async () => {
    const releaseId = await makeReleaseAtVerifying();
    verifier.reset({ ok: false, reason: 'remote-http-404' });
    process.env.WALKER_AUTO_VERIFY_DELAY_MS = '15';
    try {
      (ctx.service as unknown as { scheduleAutoVerify: (id: string) => void }).scheduleAutoVerify(releaseId);
      const deadline = Date.now() + 2500;
      let stored = await ctx.releasesRepo.findById(releaseId);
      while (stored?.stage === 'VERIFYING' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
        stored = await ctx.releasesRepo.findById(releaseId);
      }
      expect(verifier.calls.length).toBe(6);
      expect(stored?.stage).toBe('FAILED');
      expect(stored?.errorCode).toBe('remote-http-404');
    } finally {
      delete process.env.WALKER_AUTO_VERIFY_DELAY_MS;
    }
  });
});
