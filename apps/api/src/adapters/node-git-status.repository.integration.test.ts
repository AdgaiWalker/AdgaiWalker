import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as gitPlumbingCore from './git-plumbing-core';
import { NodeGitStatusRepository, computeRepoFingerprint } from './node-git-status.repository';

describe('NodeGitStatusRepository 真实仓库指纹缓存', () => {
  let repoDir: string;
  let prevRepoDir: string | undefined;

  beforeEach(async () => {
    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-git-fp-'));
    prevRepoDir = process.env.WALKER_CONTENT_REPO_DIR;
    process.env.WALKER_CONTENT_REPO_DIR = repoDir;

    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    await fs.mkdir(path.join(repoDir, 'content/log'), { recursive: true });
    await fs.writeFile(path.join(repoDir, 'content/log/alpha.md'), '# alpha\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (prevRepoDir === undefined) delete process.env.WALKER_CONTENT_REPO_DIR;
    else process.env.WALKER_CONTENT_REPO_DIR = prevRepoDir;
    await fs.rm(repoDir, { recursive: true, force: true });
  });

  it('无 .git 目录时 computeRepoFingerprint 返回 null 彻底旁路缓存', async () => {
    const plainDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-nogit-'));
    try {
      await expect(computeRepoFingerprint(plainDir)).resolves.toBeNull();
    } finally {
      await fs.rm(plainDir, { recursive: true, force: true });
    }
  });

  it('重复调用命中指纹缓存，编辑文件或提交后立即失效', async () => {
    const repo = new NodeGitStatusRepository();
    const gitSpy = vi.spyOn(gitPlumbingCore, 'gitExec');

    const first = await repo.snapshot();
    expect(first.available).toBe(true);
    expect(first.dirtyFiles).toEqual([]);
    expect(first.headCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(gitSpy).toHaveBeenCalledTimes(2);

    // 仓库未变化，第二次 snapshot 直接命中指纹缓存，不 spawn git
    const second = await repo.snapshot();
    expect(second).toEqual(first);
    expect(gitSpy).toHaveBeenCalledTimes(2);

    // 编辑 content/log 下文件，立即失效并看到 dirtyFiles
    await fs.writeFile(path.join(repoDir, 'content/log/alpha.md'), '# alpha edited with more text\n', 'utf8');
    const afterEdit = await repo.snapshot();
    expect(afterEdit.dirtyFiles).toEqual(['alpha.md']);
    expect(gitSpy).toHaveBeenCalledTimes(4);

    // 再次调用命中新指纹缓存
    const afterEditCached = await repo.snapshot();
    expect(afterEditCached).toEqual(afterEdit);
    expect(gitSpy).toHaveBeenCalledTimes(4);

    // 提交后 HEAD/ref/index 变化，立即失效并看到新的 headCommit 与干净状态
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'update'], { cwd: repoDir });
    const afterCommit = await repo.snapshot();
    expect(afterCommit.dirtyFiles).toEqual([]);
    expect(afterCommit.headCommit).not.toBe(first.headCommit);
    expect(gitSpy).toHaveBeenCalledTimes(6);
  });
});
