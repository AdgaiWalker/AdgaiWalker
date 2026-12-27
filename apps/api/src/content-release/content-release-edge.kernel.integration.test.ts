import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import type { ContentLogGitStatus, NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { ContentMutationService } from '../content-mutation/content-mutation.service';
import {
  FakeWebsiteVerifier,
  StubReleaseRunner,
  buildTestPostRaw,
  seedPreparedRelease,
  setupContentReleaseHarness,
} from '../test-support/content-release.test-harness';

const SITE = 'https://edge-release-test.example';
const VALID_POST = buildTestPostRaw({ title: '锁定文章', summary: '锁定文章摘要', body: '# 正文内容\n' });

const runner = new StubReleaseRunner();
const verifier = new FakeWebsiteVerifier();
verifier.result = { ok: false, reason: 'remote-http-404' };

let mockGitStatus: ContentLogGitStatus = {
  available: true,
  headCommit: 'head-edge',
  dirtyFiles: [],
};
const mockGit = {
  snapshot: async () => ({
    available: mockGitStatus.available,
    dirtyFiles: [...mockGitStatus.dirtyFiles],
    headCommit: mockGitStatus.headCommit,
  }),
} as unknown as NodeGitStatusRepository;

let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;
let mutation: ContentMutationService;
let lockPort: FsContentLock;

async function makeFixtureRelease(
  slug: string,
  stage: 'PREPARED' | 'COMMITTING' | 'PUSHED' | 'VERIFYING' | 'UNKNOWN',
  gitCommit: string | null = null,
  prefix = 'edge',
): Promise<string> {
  const release = await seedPreparedRelease(
    { releasesRepo: ctx.releasesRepo },
    { slug, baseHash: 'b'.repeat(64), sourceHash: 'c'.repeat(64), prefix },
  );
  if (stage !== 'PREPARED') {
    await ctx.db().contentRelease.update({
      where: { id: release.id },
      data: { stage, gitCommit },
    });
  }
  return release.id;
}

describe('内容上线边界与故障恢复集成测试（发布锁 / 对账 / 取消）', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-cr-edge-',
      adminToken: 'cr-edge-token',
      withAppModule: true,
      http: true,
      git: mockGit,
      runner,
      verifier,
    });
    process.env.PUBLIC_SITE_URL = SITE;
    mutation = ctx.moduleRef.get(ContentMutationService);
    lockPort = ctx.moduleRef.get(FsContentLock);
    await fs.writeFile(path.join(ctx.contentDir, 'post-lock.md'), VALID_POST, 'utf8');
    await fs.writeFile(path.join(ctx.contentDir, 'c18-reconcile-post.md'), '---\ntitle: x\n---\nbody\n', 'utf8');
    await fs.writeFile(path.join(ctx.contentDir, 'c19-cancel-post.md'), '---\ntitle: x\n---\nbody\n', 'utf8');
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      const prefixes = ['post-lock', 'c18-', 'c19-'];
      await db.auditRecord.deleteMany({
        where: { OR: prefixes.map((p) => ({ targetId: { startsWith: p } })) },
      });
      await db.contentRelease.deleteMany({
        where: { OR: prefixes.map((p) => ({ targetSlug: { startsWith: p } })) },
      });
      await db.contentChange.deleteMany({
        where: { OR: prefixes.map((p) => ({ targetSlug: { startsWith: p } })) },
      });
    }
    delete process.env.PUBLIC_SITE_URL;
    await ctx?.cleanup();
  });

  beforeEach(async () => {
    await fs.rm(ctx.lockFile, { force: true });
    await fs.rm(`${ctx.lockFile}.recovery`, { force: true });
  });

  afterEach(() => {
    runner.reset();
    verifier.result = { ok: false, reason: 'remote-http-404' };
    mockGitStatus = { available: true, headCommit: 'head-edge', dirtyFiles: [] };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('C13 全工作区发布锁、清单复检与死锁自愈', () => {
    it('持锁期间正本保存被 409 content-locked 拦截，释放后可保存', async () => {
      const acquired = await lockPort.tryAcquire({ owner: 'script:content-publish:1234', targetSlug: 'post-lock' });
      expect(acquired).not.toBeNull();

      const files = ctx.moduleRef.get(FsContentFileRepository);
      const initialDoc = (await files.get('post-lock'))!;

      await expect(
        mutation.saveManual({
          slug: 'post-lock',
          raw: VALID_POST + '\n尝试在发布期间混入的修改\n',
          expectedHash: initialDoc.hash,
          actor: 'owner',
          requestId: 'c13-req-conflict',
        }),
      ).rejects.toMatchObject({ response: { code: 'content-locked' } });
      expect((await files.get('post-lock'))?.hash).toBe(initialDoc.hash);

      await lockPort.release(acquired!.payload.lockId);
      const saved = await mutation.saveManual({
        slug: 'post-lock',
        raw: VALID_POST + '\n正常保存\n',
        expectedHash: initialDoc.hash,
        actor: 'owner',
        requestId: 'c13-req-ok',
      });
      expect(saved).toBeDefined();
    });

    it('批准后锁外篡改目标正本：release 拒绝且不残留锁', async () => {
      const prepared = await ctx.service.prepareRelease({ slug: 'post-lock', versionNote: 'C13 锁定版本测试' });
      expect(prepared.stage).toBe('PREPARED');

      const current = await fs.readFile(path.join(ctx.contentDir, 'post-lock.md'), 'utf8');
      await fs.writeFile(path.join(ctx.contentDir, 'post-lock.md'), current + '\n锁外篡改\n', 'utf8');
      await expect(ctx.service.release({ slug: 'post-lock', releaseId: prepared.id })).rejects.toMatchObject({
        response: { code: 'content-release-conflict' },
      });
      expect(await lockPort.inspect()).toBeNull();
    });

    it('死锁可被新发布接管且并发接管仅一方成功；活 PID 即使过期也不被抢占', async () => {
      await fs.writeFile(ctx.lockFile, JSON.stringify({
        lockId: 'lock-crashed-proc',
        owner: 'crashed-worker',
        pid: 9999999,
        acquiredAt: new Date(Date.now() - 400_000).toISOString(),
        expiresAt: new Date(Date.now() - 100_000).toISOString(),
        targetSlug: 'post-lock',
        manifestHash: 'old-hash',
      }), 'utf8');

      const first = new FsContentLock(ctx.lockFile);
      const second = new FsContentLock(ctx.lockFile);
      const attempts = await Promise.all([first.tryAcquire({ owner: 'recover-a' }), second.tryAcquire({ owner: 'recover-b' })]);
      const winners = attempts.filter((a): a is NonNullable<typeof a> => Boolean(a));
      expect(winners).toHaveLength(1);
      expect(winners[0]!.payload.lockId).not.toBe('lock-crashed-proc');

      // 活 PID 即使 expiresAt 过期也不可接管或写正本
      await fs.writeFile(ctx.lockFile, JSON.stringify({
        ...winners[0]!.payload,
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
      }), 'utf8');
      expect(await lockPort.tryAcquire({ owner: 'script:concurrent-release' })).toBeNull();
      const files = ctx.moduleRef.get(FsContentFileRepository);
      const current = (await files.get('post-lock'))!;
      await expect(mutation.saveManual({
        slug: 'post-lock',
        raw: current.raw + '\n并发写入\n',
        expectedHash: current.hash,
        actor: 'owner',
        requestId: 'c13-expired-live-owner',
      })).rejects.toMatchObject({ response: { code: 'content-locked' } });
    });

    it('.recovery 互斥文件在活 PID 时阻断写锁，在死亡超过 30 秒后自动自愈', async () => {
      const recoveryFile = `${ctx.lockFile}.recovery`;
      await fs.writeFile(recoveryFile, JSON.stringify({ pid: process.pid, at: Date.now() }));
      expect(await lockPort.isLocked()).toBe(true);
      expect(await lockPort.tryAcquire({ owner: 'racing-new-publisher' })).toBeNull();

      await fs.writeFile(recoveryFile, JSON.stringify({ pid: 9999999, at: Date.now() - 45_000 }));
      expect(await lockPort.isLocked()).toBe(false);
      const acquired = await lockPort.tryAcquire({ owner: 'fresh-publisher' });
      expect(acquired).not.toBeNull();
      if (acquired) await lockPort.release(acquired.payload.lockId);
    });
  });

  describe('C18 结果不明发布核对（reconcile）', () => {
    const SLUG = 'c18-reconcile-post';

    it('UNKNOWN 线上已确证 → 转为 PUBLISHED 且不重复提交', async () => {
      const releaseId = await makeFixtureRelease(SLUG, 'UNKNOWN', 'commit-pushed-c18', 'c18');
      verifier.result = { ok: true, verifiedHash: 'c'.repeat(64), htmlMatched: true };

      const result = await ctx.service.reconcile(releaseId);
      expect(result).toMatchObject({
        resolved: true,
        previousStage: 'UNKNOWN',
        currentStage: 'PUBLISHED',
        verifiedHash: 'c'.repeat(64),
        nextAction: 'none',
      });
      expect(runner.calls).toBe(0);
    });

    it('UNKNOWN 只有本地 commit 且无远端证据时保留 UNKNOWN', async () => {
      const releaseId = await makeFixtureRelease(SLUG, 'UNKNOWN', 'commit-pushed-c18', 'c18');
      const result = await ctx.service.reconcile(releaseId);
      expect(result).toMatchObject({ resolved: false, currentStage: 'UNKNOWN', nextAction: 'check-git-remote' });
      expect(runner.calls).toBe(0);
      expect((await ctx.releasesRepo.findById(releaseId))?.stage).toBe('UNKNOWN');
    });

    it('COMMITTING 目标文件脏 → FAILED(commit-interrupted)；同名后缀脏或 git 不可用 → UNKNOWN', async () => {
      const relDirty = await makeFixtureRelease(SLUG, 'COMMITTING', null, 'c18');
      mockGitStatus = { available: true, headCommit: 'head-c18', dirtyFiles: [`${SLUG}.md`] };
      const rDirty = await ctx.service.reconcile(relDirty);
      expect(rDirty).toMatchObject({ resolved: true, previousStage: 'COMMITTING', currentStage: 'FAILED', nextAction: 'none' });
      expect((await ctx.releasesRepo.findById(relDirty))?.errorCode).toBe('commit-interrupted');

      const relSibling = await makeFixtureRelease(SLUG, 'COMMITTING', null, 'c18');
      mockGitStatus = { available: true, headCommit: 'head-c18', dirtyFiles: [`${SLUG}-2.md`] };
      expect(await ctx.service.reconcile(relSibling)).toMatchObject({
        resolved: false, currentStage: 'UNKNOWN', nextAction: 'check-git-remote',
      });

      const relNoGit = await makeFixtureRelease(SLUG, 'COMMITTING', null, 'c18');
      mockGitStatus = { available: false, headCommit: null, dirtyFiles: [] };
      const rNoGit = await ctx.service.reconcile(relNoGit);
      expect(rNoGit).toMatchObject({ resolved: false, currentStage: 'UNKNOWN', nextAction: 'check-git-remote' });
      expect(rNoGit.details).toContain('保持 UNKNOWN 状态');
    });
  });

  describe('C19 取消发布核验（cancel）', () => {
    const SLUG = 'c19-cancel-post';

    it('PREPARED 可直接取消；COMMITTING 转 UNKNOWN；PUSHED 转核对（404→VERIFYING / 线上已上线→PUBLISHED）', async () => {
      const relPrepared = await makeFixtureRelease(SLUG, 'PREPARED', null, 'c19');
      expect(await ctx.service.cancel(relPrepared)).toMatchObject({ cancelled: true, stage: 'FAILED' });
      expect((await ctx.releasesRepo.findById(relPrepared))?.errorCode).toBe('cancelled-before-dispatch');

      const relCommit = await makeFixtureRelease(SLUG, 'COMMITTING', null, 'c19');
      const resCommit = await ctx.service.cancel(relCommit);
      expect(resCommit.cancelled).toBe(false);
      expect(resCommit.stage).toBe('UNKNOWN');
      expect(resCommit.message).toContain('核对');

      const relPushed404 = await makeFixtureRelease(SLUG, 'PUSHED', 'commit-already-pushed-c19', 'c19');
      verifier.result = { ok: false, reason: 'remote-http-404' };
      const res404 = await ctx.service.cancel(relPushed404);
      expect(res404.cancelled).toBe(false);
      expect(res404.stage).toBe('VERIFYING');
      expect(res404.message).toContain('无法直接取消');

      const relPushedOk = await makeFixtureRelease(SLUG, 'PUSHED', 'commit-already-pushed-c19', 'c19');
      verifier.result = { ok: true, verifiedHash: 'c'.repeat(64), htmlMatched: true };
      const resOk = await ctx.service.cancel(relPushedOk);
      expect(resOk.cancelled).toBe(false);
      expect(resOk.stage).toBe('PUBLISHED');
      expect(resOk.message).toContain('已确证为已发布');
      expect((await ctx.releasesRepo.findById(relPushedOk))?.verifiedHash).toBe('c'.repeat(64));
    });
  });
});
