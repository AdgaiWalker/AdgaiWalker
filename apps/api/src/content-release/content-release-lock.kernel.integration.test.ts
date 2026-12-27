import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import { ContentMutationService } from '../content-mutation/content-mutation.service';
import {
  StubReleaseRunner,
  buildTestPostRaw,
  createStubGitStatus,
  setupContentReleaseHarness,
} from '../test-support/content-release.test-harness';

const VALID_POST = buildTestPostRaw({ title: '锁定文章', summary: '锁定文章摘要', body: '# 正文内容\n' });
let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;
let mutation: ContentMutationService;
let lockPort: FsContentLock;

describe('C13 全工作区发布锁和清单复检', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c13-',
      adminToken: 'c13-lock-token',
      withAppModule: true,
      http: true,
      git: createStubGitStatus({ dirtyFiles: ['post-lock.md'], headCommit: 'head-c13' }),
      runner: new StubReleaseRunner(),
    });
    await fs.writeFile(path.join(ctx.contentDir, 'post-lock.md'), VALID_POST, 'utf8');
    mutation = ctx.moduleRef.get(ContentMutationService);
    lockPort = ctx.moduleRef.get(FsContentLock);
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  beforeEach(async () => {
    await fs.rm(ctx.lockFile, { force: true });
  });

  it('发布持有锁期间，工作区保存被拦截 (409 content-locked)，防止并行混入', async () => {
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

  it('构建提交前复检发现目标正本在批准后发生变化，原发布批准与清单失效 (锁外变化可检测)', async () => {
    const prepared = await ctx.service.prepareRelease({ slug: 'post-lock', versionNote: 'C13 锁定版本测试' });
    expect(prepared.stage).toBe('PREPARED');

    await fs.writeFile(path.join(ctx.contentDir, 'post-lock.md'), VALID_POST + '\n锁外篡改\n', 'utf8');
    await expect(ctx.service.release({ slug: 'post-lock', releaseId: prepared.id })).rejects.toMatchObject({
      response: { code: 'content-release-conflict' },
    });
    expect(await lockPort.inspect()).toBeNull();
  });

  it('超时或崩溃锁具有可核验恢复机制，不永久锁死', async () => {
    await fs.mkdir(path.dirname(ctx.lockFile), { recursive: true });
    await fs.writeFile(ctx.lockFile, JSON.stringify({
      lockId: 'lock-crashed-proc',
      owner: 'crashed-worker',
      pid: 9999999,
      acquiredAt: new Date(Date.now() - 400_000).toISOString(),
      expiresAt: new Date(Date.now() - 100_000).toISOString(),
      targetSlug: 'post-lock',
      manifestHash: 'old-hash',
    }, null, 2), 'utf8');

    const takeOver = await lockPort.tryAcquire({ owner: 'api:new-release-worker', targetSlug: 'post-lock' });
    expect(takeOver).not.toBeNull();
    expect(takeOver?.payload.owner).toBe('api:new-release-worker');
    expect(takeOver?.payload.lockId).not.toBe('lock-crashed-proc');
    expect(await lockPort.release(takeOver!.payload.lockId)).toBe(true);
  });

  it('持锁进程仍存活时即使超过租期也不能接管或写入正本', async () => {
    const acquired = await lockPort.tryAcquire({ owner: 'api:long-release', targetSlug: 'post-lock' });
    expect(acquired).not.toBeNull();
    await fs.writeFile(ctx.lockFile, JSON.stringify({
      ...acquired!.payload,
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    }), 'utf8');

    expect(await lockPort.tryAcquire({ owner: 'script:concurrent-release' })).toBeNull();
    const files = ctx.moduleRef.get(FsContentFileRepository);
    const current = (await files.get('post-lock'))!;
    await expect(mutation.saveManual({
      slug: 'post-lock', raw: current.raw + '\n并发写入\n', expectedHash: current.hash,
      actor: 'owner', requestId: 'c13-expired-live-owner',
    })).rejects.toMatchObject({ response: { code: 'content-locked' } });
  });

  it('两个进程同时接管过期死锁时只能有一个成功', async () => {
    await fs.writeFile(ctx.lockFile, JSON.stringify({
      lockId: 'dead-lock', owner: 'crashed-worker', pid: 9999999,
      acquiredAt: new Date(Date.now() - 600_000).toISOString(),
      expiresAt: new Date(Date.now() - 300_000).toISOString(),
    }));
    const first = new FsContentLock(ctx.lockFile);
    const second = new FsContentLock(ctx.lockFile);
    const attempts = await Promise.all([first.tryAcquire({ owner: 'recover-a' }), second.tryAcquire({ owner: 'recover-b' })]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
  });

  it('死锁恢复正在进行时正本写入仍视为被锁定', async () => {
    await fs.writeFile(ctx.lockFile, JSON.stringify({
      lockId: 'dead-with-recovery', owner: 'crashed-worker', pid: 9999999,
      acquiredAt: new Date(Date.now() - 600_000).toISOString(),
      expiresAt: new Date(Date.now() - 300_000).toISOString(),
    }));
    const recoveryFile = `${ctx.lockFile}.recovery`;
    await fs.writeFile(recoveryFile, JSON.stringify({ pid: process.pid, at: Date.now() }));
    try {
      expect(await lockPort.isLocked()).toBe(true);
    } finally {
      await fs.rm(recoveryFile, { force: true });
    }
  });

  it('恢复互斥文件尚在时不得创建新锁，即使主锁文件暂时不存在', async () => {
    const recoveryFile = `${ctx.lockFile}.recovery`;
    await fs.writeFile(recoveryFile, JSON.stringify({ pid: process.pid, at: Date.now() }));
    try {
      expect(await lockPort.tryAcquire({ owner: 'racing-new-publisher' })).toBeNull();
    } finally {
      await fs.rm(recoveryFile, { force: true });
    }
  });

  it('遗留超过 30 秒且原 PID 已死亡的 .recovery 会自动自愈，不再永久阻断新锁与写盘', async () => {
    const recoveryFile = `${ctx.lockFile}.recovery`;
    await fs.writeFile(recoveryFile, JSON.stringify({ pid: 9999999, at: Date.now() - 45_000 }));
    try {
      expect(await lockPort.isLocked()).toBe(false);
      const acquired = await lockPort.tryAcquire({ owner: 'fresh-publisher' });
      expect(acquired).not.toBeNull();
      if (acquired) await lockPort.release(acquired.payload.lockId);
    } finally {
      await fs.rm(recoveryFile, { force: true });
    }
  });
});
