import { afterEach, describe, expect, it, vi } from 'vitest';

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  execFile: execFileMock,
}));

vi.mock('./content-repo-dir', () => ({
  resolveContentRepoRoot: () => '/fake/content/repo',
}));

import { NodeGitStatusRepository } from './node-git-status.repository';

describe('NodeGitStatusRepository in-flight 合并', () => {
  afterEach(() => {
    execFileMock.mockReset();
  });

  it('并发 snapshot() 共享同一轮 git 调用并在完成后清零，不做陈旧缓存', async () => {
    let callBatch = 0;
    const deferred: Array<() => void> = [];

    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, res: { stdout: string; stderr: string }) => void) => {
      const isStatus = args[0] === 'status';
      const batch = callBatch;
      deferred.push(() => {
        if (isStatus) {
          cb(null, { stdout: batch === 0 ? ' M content/log/a.md\0' : ' M content/log/b.md\0', stderr: '' });
        } else {
          cb(null, { stdout: batch === 0 ? 'commit-111\n' : 'commit-222\n', stderr: '' });
        }
      });
    });

    const repo = new NodeGitStatusRepository();

    const p1 = repo.snapshot();
    const p2 = repo.snapshot();
    const p3 = repo.snapshot();

    // 三次并发 snapshot 只触发一轮 git status + git log（共 2 次 execFile）
    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(p2).toBe(p1);
    expect(p3).toBe(p1);

    for (const resolve of deferred.splice(0)) resolve();

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual({ available: true, dirtyFiles: ['a.md'], headCommit: 'commit-111' });
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);

    // 完成后再次调用，必须重新执行 git，返回最新结果（零陈旧缓存）
    callBatch = 1;
    const p4 = repo.snapshot();
    expect(execFileMock).toHaveBeenCalledTimes(4);
    for (const resolve of deferred.splice(0)) resolve();

    await expect(p4).resolves.toEqual({
      available: true,
      dirtyFiles: ['b.md'],
      headCommit: 'commit-222',
    });
  });
});
