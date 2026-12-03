/**
 * 脚本子进程封装（`content:publish` / `content:pull` / `check-content-dirty` 共用）。
 *
 * `runGit` 固定 `shell: false`，参数不经过 shell 解析；
 * `runPnpm` 仅对固定命令在 Windows 下启用 `.cmd` shim 解析。
 */
import { spawnSync } from 'node:child_process';
import { repoRoot as root } from './paths';

export interface ExecResult {
  status: number;
  stdout: string;
  stderr: string;
}

export function runGit(
  args: string[],
  opts?: { capture?: boolean; cwd?: string },
): ExecResult {
  const capture = opts?.capture ?? false;
  const result = spawnSync('git', args, {
    cwd: opts?.cwd ?? root,
    encoding: 'utf8',
    shell: false,
    stdio: capture ? 'pipe' : 'inherit',
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function runPnpm(
  args: string[],
  opts?: { capture?: boolean; cwd?: string },
): ExecResult {
  const capture = opts?.capture ?? false;
  const result = spawnSync('pnpm', args, {
    cwd: opts?.cwd ?? root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: capture ? 'pipe' : 'inherit',
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}
