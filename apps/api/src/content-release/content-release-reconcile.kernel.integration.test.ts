import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ContentLogGitStatus, NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import {
  FakeWebsiteVerifier,
  StubReleaseRunner,
  seedPreparedRelease,
  setupContentReleaseHarness,
} from './content-release.test-harness';

const SITE = 'https://reconcile-test.example';
const SLUG = 'c18-reconcile-post';
const SOURCE_HASH = 'c'.repeat(64);
const BASE_HASH = 'b'.repeat(64);

const runner = new StubReleaseRunner();
const verifier = new FakeWebsiteVerifier();
verifier.result = { ok: false, reason: 'remote-http-404' };

let mockGitStatus: ContentLogGitStatus = {
  available: true, headCommit: 'head-c18', dirtyFiles: [],
};
const mockGit = {
  snapshot: async () => ({
    available: mockGitStatus.available,
    dirtyFiles: [...mockGitStatus.dirtyFiles],
    headCommit: mockGitStatus.headCommit,
  }),
} as unknown as NodeGitStatusRepository;

let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

async function makeFixtureRelease(stage: 'COMMITTING' | 'PUSHED' | 'VERIFYING' | 'UNKNOWN', gitCommit?: string | null): Promise<string> {
  const release = await seedPreparedRelease(
    { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
    { slug: SLUG, baseHash: BASE_HASH, sourceHash: SOURCE_HASH, prefix: 'c18' },
  );
  await ctx.db().contentRelease.update({
    where: { id: release.id },
    data: { stage, gitCommit: gitCommit ?? null },
  });
  return release.id;
}

describe('C18 结果不明的发布核对（Kernel 集成测试）', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({ prefix: 'walker-c18-', git: mockGit, runner, verifier });
    process.env.PUBLIC_SITE_URL = SITE;
    await fs.writeFile(path.join(ctx.contentDir, `${SLUG}.md`), '---\ntitle: x\n---\nbody\n', 'utf8');
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.contentRelease.deleteMany({ where: { targetSlug: { startsWith: 'c18-' } } });
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c18-' } } });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  afterEach(() => {
    runner.reset();
    verifier.result = { ok: false, reason: 'remote-http-404' };
    mockGitStatus = { available: true, headCommit: 'head-c18', dirtyFiles: [] };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('服务重启后状态为 UNKNOWN，若线上已是目标版本，reconcile 转为 PUBLISHED 且不重复提交', async () => {
    const releaseId = await makeFixtureRelease('UNKNOWN', 'commit-pushed-c18');
    verifier.result = { ok: true, verifiedHash: SOURCE_HASH, htmlMatched: true };

    const result = await ctx.service.reconcile(releaseId);

    expect(result.resolved).toBe(true);
    expect(result.previousStage).toBe('UNKNOWN');
    expect(result.currentStage).toBe('PUBLISHED');
    expect(result.verifiedHash).toBe(SOURCE_HASH);
    expect(result.nextAction).toBe('none');
    expect(runner.calls).toBe(0);

    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored?.stage).toBe('PUBLISHED');
    expect(stored?.verifiedHash).toBe(SOURCE_HASH);
  });

  it('UNKNOWN 只有本地 commit 而无远端证据时保留 UNKNOWN，严禁重复提交', async () => {
    const releaseId = await makeFixtureRelease('UNKNOWN', 'commit-pushed-c18');
    verifier.result = { ok: false, reason: 'remote-http-404' };

    const result = await ctx.service.reconcile(releaseId);

    expect(result.resolved).toBe(false);
    expect(result.previousStage).toBe('UNKNOWN');
    expect(result.currentStage).toBe('UNKNOWN');
    expect(result.nextAction).toBe('check-git-remote');
    expect(runner.calls).toBe(0);
    expect((await ctx.releasesRepo.findById(releaseId))?.stage).toBe('UNKNOWN');
  });

  it('COMMITTING 阶段异常中断且工作区仍未提交：reconcile 将中断置为 FAILED', async () => {
    const releaseId = await makeFixtureRelease('COMMITTING', null);
    verifier.result = { ok: false, reason: 'remote-http-404' };
    mockGitStatus = { available: true, headCommit: 'head-c18', dirtyFiles: [`${SLUG}.md`] };

    const result = await ctx.service.reconcile(releaseId);

    expect(result.resolved).toBe(true);
    expect(result.previousStage).toBe('COMMITTING');
    expect(result.currentStage).toBe('FAILED');
    expect(result.nextAction).toBe('none');
    expect(result.details).toContain('可重新发起发布');

    const stored = await ctx.releasesRepo.findById(releaseId);
    expect(stored?.stage).toBe('FAILED');
    expect(stored?.errorCode).toBe('commit-interrupted');
  });

  it('仅同名后缀文章（slug-2.md）处于脏状态时，不误判目标文章为 commit-interrupted', async () => {
    const releaseId = await makeFixtureRelease('COMMITTING', null);
    verifier.result = { ok: false, reason: 'remote-http-404' };
    mockGitStatus = { available: true, headCommit: 'head-c18', dirtyFiles: [`${SLUG}-2.md`] };

    const result = await ctx.service.reconcile(releaseId);

    expect(result.resolved).toBe(false);
    expect(result.currentStage).toBe('UNKNOWN');
    expect(result.nextAction).toBe('check-git-remote');
  });

  it('无法确证事实时保留 UNKNOWN，并给出明确 nextAction（check-git-remote）', async () => {
    const releaseId = await makeFixtureRelease('COMMITTING', null);
    verifier.result = { ok: false, reason: 'remote-verification-failed' };
    mockGitStatus = { available: false, headCommit: null, dirtyFiles: [] };

    const result = await ctx.service.reconcile(releaseId);

    expect(result.resolved).toBe(false);
    expect(result.currentStage).toBe('UNKNOWN');
    expect(result.nextAction).toBe('check-git-remote');
    expect(result.details).toContain('保持 UNKNOWN 状态');
    expect((await ctx.releasesRepo.findById(releaseId))?.stage).toBe('UNKNOWN');
  });
});
