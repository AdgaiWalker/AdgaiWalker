/**
 * git 状态适配器（Node 实现）— content/log 定向、O(1)（PRD A3 / TECH-DESIGN §6.3）
 *
 * 只跑两条固定命令、参数全为常量、无 shell：
 *   1) git status --porcelain -z -- content/log   （一次拿到脏文件集合，-z 免引号歧义）
 *   2) git log -1 --format=%H                     （一次拿到 HEAD）
 * 禁止逐文件 git log（content/log 上百篇时会线性 spawn 进程）。
 * git 不可用（未安装 / 非仓库 / 命令失败）一律如实置 available=false，不编造脏/干净。
 */
import fsSync, { type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { SECONDARY_LOCALES } from '@walker/shared/i18n';
import { resolveContentRepoRoot } from './content-log-dir';
import { gitExec, parseGitPorcelainPaths } from './git-plumbing-core';

export interface ContentLogGitStatus {
  available: boolean;
  dirtyFiles: string[];
  headCommit: string | null;
}

/** pathspec 常量：只问内容目录，避免整仓 status 随代码树规模变慢 */
const CONTENT_LOG_PATH = 'content/log';

async function statTag(filePath: string, optional: boolean): Promise<string | null> {
  try {
    const st = await fs.stat(filePath);
    return `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'missing';
    }
    return null;
  }
}

function hasGitDirectorySync(repoRoot: string): boolean {
  try {
    return fsSync.statSync(path.join(repoRoot, '.git')).isDirectory();
  } catch {
    return false;
  }
}

export async function computeRepoFingerprint(repoRoot: string): Promise<string | null> {
  const gitDir = path.join(repoRoot, '.git');
  try {
    const gitStat = await fs.stat(gitDir);
    if (!gitStat.isDirectory()) return null;
  } catch {
    return null;
  }

  const headPath = path.join(gitDir, 'HEAD');
  let headRaw: string;
  try {
    headRaw = (await fs.readFile(headPath, 'utf8')).trim();
  } catch {
    return null;
  }

  const refPath = headRaw.startsWith('ref:')
    ? path.resolve(gitDir, headRaw.slice(4).trim())
    : null;
  if (refPath && !refPath.startsWith(path.resolve(gitDir) + path.sep)) {
    return null;
  }

  const contentLogDir = path.join(repoRoot, CONTENT_LOG_PATH);
  let logDirStat: Stats;
  let logNames: string[];
  try {
    const [st, names] = await Promise.all([
      fs.stat(contentLogDir),
      fs.readdir(contentLogDir),
    ]);
    if (!st.isDirectory()) return null;
    logDirStat = st;
    logNames = names.sort();
  } catch {
    return null;
  }

  const [headTag, refTag, packedRefsTag, indexTag, ...entryTags] = await Promise.all([
    statTag(headPath, false),
    refPath ? statTag(refPath, true) : Promise.resolve('detached'),
    statTag(path.join(gitDir, 'packed-refs'), true),
    statTag(path.join(gitDir, 'index'), true),
    ...logNames.map(async (name) => {
      const tag = await statTag(path.join(contentLogDir, name), false);
      return tag ? `${name}=${tag}` : null;
    }),
  ]);

  if (!headTag || !refTag || !packedRefsTag || !indexTag || entryTags.some((t) => t === null)) {
    return null;
  }

  const localeSubTags = await Promise.all(
    SECONDARY_LOCALES.map(async (locale): Promise<string[]> => {
      const subDir = path.join(contentLogDir, locale);
      let subNames: string[];
      try {
        subNames = (await fs.readdir(subDir)).sort();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        return [];
      }
      const tags = await Promise.all(
        subNames.map(async (name) => {
          const tag = await statTag(path.join(subDir, name), true);
          return `${locale}/${name}=${tag ?? 'err'}`;
        }),
      );
      return tags;
    }),
  );

  return [
    headRaw,
    headTag,
    refTag,
    packedRefsTag,
    indexTag,
    `${logDirStat.mtimeMs}:${logDirStat.ctimeMs}:${logDirStat.size}:${logDirStat.ino}`,
    ...entryTags,
    ...localeSubTags.flat(),
  ].join('|');
}

@Injectable()
export class NodeGitStatusRepository {
  private pendingSnapshot: Promise<ContentLogGitStatus> | null = null;
  private cached: { fingerprint: string; value: ContentLogGitStatus } | null = null;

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
    if (!cwd) {
      this.cached = null;
      return { available: false, dirtyFiles: [], headCommit: null };
    }
    // Keep fake/non-git paths synchronous before invoking gitExec so concurrent
    // callers share the exact same tick without introducing microtask latency.
    let fingerprint: string | null = null;
    if (hasGitDirectorySync(cwd)) {
      fingerprint = await computeRepoFingerprint(cwd);
      if (fingerprint !== null && this.cached?.fingerprint === fingerprint) {
        return {
          ...this.cached.value,
          dirtyFiles: [...this.cached.value.dirtyFiles],
        };
      }
    } else {
      this.cached = null;
    }

    try {
      const [statusStdout, headStdout] = await Promise.all([
        gitExec(cwd, ['status', '--porcelain', '-z', '--', CONTENT_LOG_PATH], {
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        }),
        gitExec(cwd, ['log', '-1', '--format=%H']),
      ]);
      const headCommit = headStdout.trim();
      const value: ContentLogGitStatus = {
        available: true,
        dirtyFiles: parseGitPorcelainPaths(statusStdout).map((file) => path.basename(file)),
        headCommit: headCommit || null,
      };
      this.cached = fingerprint !== null ? { fingerprint, value } : null;
      return {
        ...value,
        dirtyFiles: [...value.dirtyFiles],
      };
    } catch {
      this.cached = null;
      // git 不可用不是错误状态而是事实缺失：如实上报，由展示层显示「未知」
      return { available: false, dirtyFiles: [], headCommit: null };
    }
  }
}
