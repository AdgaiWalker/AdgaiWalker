import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeWebsiteVerifier,
  StubReleaseRunner,
  buildTestPostRaw,
  createStubGitStatus,
  seedPreparedRelease,
  setupContentReleaseHarness,
  sha256,
} from './content-release.test-harness';

const runner = new StubReleaseRunner();
runner.mode = 'controllable';
const verifier = new FakeWebsiteVerifier();
verifier.result = { ok: false, reason: 'not-deployed' };

const HEAD_COMMIT = 'commit-c14-abc1234567890';
const VALID_POST = buildTestPostRaw({ title: '阶段文章', summary: '阶段文章摘要', body: '# 正文内容\n' });

let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

describe('C14 发布阶段与幂等脚本调用', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c14-',
      adminToken: 'c14-stages-token',
      git: createStubGitStatus({ dirtyFiles: ['c14-stage-post.md'], headCommit: HEAD_COMMIT }),
      runner,
      verifier,
      http: true,
    });
    await fs.writeFile(path.join(ctx.contentDir, 'c14-stage-post.md'), VALID_POST, 'utf8');
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.auditRecord.deleteMany({ where: { targetId: { startsWith: 'c14-' } } });
      await db.contentRelease.deleteMany({ where: { targetSlug: { startsWith: 'c14-' } } });
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c14-' } } });
      await db.authorizationGrant.deleteMany({ where: { id: { startsWith: 'c14-' } } });
    }
    await ctx?.cleanup();
  });

  beforeEach(async () => {
    await fs.rm(ctx.lockFile, { force: true });
    runner.reset();
  });

  async function createFixtureRelease(slug: string) {
    const sourceHash = (await ctx.service.preflight(slug)).publicHash!;
    const release = await seedPreparedRelease(
      { db: ctx.db(), changesRepo: ctx.changesRepo, releasesRepo: ctx.releasesRepo },
      { slug, baseHash: 'a'.repeat(64), sourceHash, appliedFileHash: sha256(VALID_POST), prefix: 'c14' },
    );
    return { release };
  }

  it('批准后正本改变时拒绝执行，保留 PREPARED 且不启动脚本', async () => {
    const slug = 'c14-stage-post';
    const { release } = await createFixtureRelease(slug);
    const full = path.join(ctx.contentDir, `${slug}.md`);
    await fs.writeFile(full, VALID_POST + '\n批准后修改\n', 'utf8');
    try {
      await expect(ctx.service.release({ slug, releaseId: release.id })).rejects.toMatchObject({
        response: { code: 'content-release-conflict' },
      });
      expect(runner.calls).toBe(0);
      expect((await ctx.releasesRepo.findById(release.id))?.stage).toBe('PREPARED');
    } finally {
      await fs.writeFile(full, VALID_POST, 'utf8');
    }
  });

  it('显式 L2 授权在批准后撤销时执行拒绝', async () => {
    const slug = 'c14-stage-post';
    const db = ctx.db();
    const grantId = `c14-grant-${randomUUID().slice(0, 8)}`;
    await db.authorizationGrant.create({
      data: {
        id: grantId, principalType: 'owner', principalId: 'owner', agentId: 'agent-c14',
        origin: 'admin', actions: ['content:publish'], resourceScope: { kind: 'content', ids: [slug] },
        expiresAt: new Date(Date.now() + 3_600_000), runLimit: 1, usageLimit: 1000,
      },
    });
    const release = await ctx.service.prepareRelease({ slug, grantId, requestKey: `c14-explicit-${randomUUID()}` });
    await db.authorizationGrant.update({ where: { id: grantId }, data: { revokedAt: new Date(), revision: { increment: 1 } } });
    await expect(ctx.service.release({ slug, releaseId: release.id })).rejects.toMatchObject({
      response: { code: 'grant-denied' },
    });
    expect(runner.calls).toBe(0);
    expect((await ctx.releasesRepo.findById(release.id))?.stage).toBe('PREPARED');
  });

  it('发布阶段流转推进：PREPARED -> COMMITTING -> PUSHED -> VERIFYING，且退出码0不等于PUBLISHED', async () => {
    const slug = 'c14-stage-post';
    const { release } = await createFixtureRelease(slug);
    expect(release.stage).toBe('PREPARED');

    const dispatch = await ctx.service.release({ slug, releaseId: release.id });
    expect(dispatch.status).toBe('RUNNING');
    await vi.waitFor(() => expect(runner.calls).toBeGreaterThanOrEqual(1), { timeout: 3000 });

    runner.finish({ exitCode: 0, stdout: '{"tail":["发布成功"]}', stderr: '', timedOut: false, exitProof: 'exited' });

    await vi.waitFor(async () => {
      const current = await ctx.releasesRepo.findById(release.id);
      expect(current?.stage).toBe('VERIFYING');
      expect(current?.gitCommit).toBe(HEAD_COMMIT);
      expect(current?.stage).not.toBe('PUBLISHED');
    }, { timeout: 3000 });
  });

  it('重复请求复用已在途发布 (幂等)，不启动重复子进程', async () => {
    const slug = 'c14-stage-post';
    const { release } = await createFixtureRelease(slug);

    const run1 = await ctx.service.release({ slug, releaseId: release.id });
    expect(run1.status).toBe('RUNNING');
    const run2 = await ctx.service.release({ slug, releaseId: release.id });
    expect(run2.runId).toBe(run1.runId);
    expect(run2.status).toBe('RUNNING');

    await vi.waitFor(() => expect(runner.calls).toBe(1), { timeout: 3000 });
    runner.finish({ exitCode: 0, stdout: '{}', stderr: '', timedOut: false, exitProof: 'exited' });
    await vi.waitFor(async () => expect((await ctx.releasesRepo.findById(release.id))?.stage).toBe('VERIFYING'), { timeout: 3000 });
  });

  it('脚本仍运行时核对不能把脏正本误判成提交中断', async () => {
    const slug = 'c14-stage-post';
    const { release } = await createFixtureRelease(slug);
    await ctx.service.release({ slug, releaseId: release.id });
    await vi.waitFor(() => expect(runner.calls).toBe(1));
    const result = await ctx.service.reconcile(release.id);
    expect(result.resolved).toBe(false);
    expect(result.currentStage).toBe('COMMITTING');
    runner.finish({ exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{}', stderr: '' });
    await vi.waitFor(async () => expect((await ctx.releasesRepo.findById(release.id))?.stage).toBe('VERIFYING'));
  });

  it('脚本启动后的非零退出保留 UNKNOWN，避免把可能已推送的内容记为失败', async () => {
    const slug = 'c14-stage-post';
    const { release } = await createFixtureRelease(slug);
    const dispatch = await ctx.service.release({ slug, releaseId: release.id });
    expect(dispatch.status).toBe('RUNNING');
    await vi.waitFor(() => expect(runner.calls).toBeGreaterThanOrEqual(1), { timeout: 3000 });

    runner.finish({ exitCode: 1, stdout: '', stderr: 'git push rejected', timedOut: false, exitProof: 'exited' });

    await vi.waitFor(async () => {
      const current = await ctx.releasesRepo.findById(release.id);
      expect(current?.stage).toBe('UNKNOWN');
      expect(current?.errorCode).toBe('release-outcome-unknown');
      expect(current?.id).toBe(release.id);
      expect(current?.sourceHash).toBe(release.sourceHash);
    }, { timeout: 3000 });
  });

  it('进程树退出无法证明时保留发布锁，防止下一次发布混入', async () => {
    const slug = 'c14-stage-post';
    const { release } = await createFixtureRelease(slug);
    await ctx.service.release({ slug, releaseId: release.id });
    await vi.waitFor(() => expect(runner.calls).toBe(1));
    runner.finish({ exitCode: 0, timedOut: false, stdout: '', stderr: '', exitProof: 'unproven' });
    await vi.waitFor(async () => expect((await ctx.releasesRepo.findById(release.id))?.stage).toBe('UNKNOWN'));
    expect(await fs.stat(ctx.lockFile)).toBeDefined();
  });
});
