/**
 * git 状态适配器（Node 实现）— content/log 定向、O(1)（PRD A3 / TECH-DESIGN §6.3）
 *
 * 只跑两条固定命令、参数全为常量、无 shell：
 *   1) git status --porcelain -z -- content/log   （一次拿到脏文件集合，-z 免引号歧义）
 *   2) git log -1 --format=%H                     （一次拿到 HEAD）
 * 禁止逐文件 git log（content/log 上百篇时会线性 spawn 进程）。
 * git 不可用（未安装 / 非仓库 / 命令失败）一律如实置 available=false，不编造脏/干净。
 */
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { resolveContentRepoRoot } from './content-log-dir';
import { gitExec, parseGitPorcelainPaths } from './git-plumbing-core';

export interface ContentLogGitStatus {
  available: boolean;
  dirtyFiles: string[];
  headCommit: string | null;
}

/** pathspec 常量：只问内容目录，避免整仓 status 随代码树规模变慢 */
const CONTENT_LOG_PATH = 'content/log';

@Injectable()
export class NodeGitStatusRepository {
  private pendingSnapshot: Promise<ContentLogGitStatus> | null = null;

  snapshot(): Promise<ContentLogGitStatus> {
    if (this.pendingSnapshot) return this.pendingSnapshot;
    const run = this.computeSnapshot().finally(() => {
      if (this.pendingSnapshot === run) {
        this.pendingSnapshot = null;
      }
    });
    this.pendingSnapshot = run;
    return run;
  }

  private async computeSnapshot(): Promise<ContentLogGitStatus> {
    const cwd = resolveContentRepoRoot();
    if (!cwd) return { available: false, dirtyFiles: [], headCommit: null };
    try {
      const [statusStdout, headStdout] = await Promise.all([
        gitExec(cwd, ['status', '--porcelain', '-z', '--', CONTENT_LOG_PATH]),
        gitExec(cwd, ['log', '-1', '--format=%H']),
      ]);
      const headCommit = headStdout.trim();
      return {
        available: true,
        dirtyFiles: parseGitPorcelainPaths(statusStdout).map((file) => path.basename(file)),
        headCommit: headCommit || null,
      };
    } catch {
      // git 不可用不是错误状态而是事实缺失：如实上报，由展示层显示「未知」
      return { available: false, dirtyFiles: [], headCommit: null };
    }
  }
}
