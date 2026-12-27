import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeLf } from '@walker/shared/content';
import type { ContentSyncConflictDetail } from '@walker/shared/ops';
import { atomicWriteFile } from '../common/fs-atomic';

const execFileAsync = promisify(execFile);
const TEXT_RE = /\.(md|mdx|json|txt|yml|yaml)$/i;

export const gitBlobSha1 = (b: Buffer) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');

export const textBytes = (relPath: string, raw: Buffer) =>
  TEXT_RE.test(relPath) ? Buffer.from(normalizeLf(raw.toString('utf8')), 'utf8') : raw;

export async function gitExec(cwd: string, args: string[], opts?: { env?: NodeJS.ProcessEnv; timeout?: number }): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: opts?.env ?? process.env,
    timeout: opts?.timeout ?? 30_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

export async function gitTry(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitExec(cwd, args)).trim();
  } catch {
    return null;
  }
}

export function gitSpawnBuf(cwd: string, args: string[], stdin?: Buffer, timeoutMs = 30_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
    const chunks: Buffer[] = [];
    let err = '';
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      done(() => reject(new Error(`git ${args[0]} timed out (${timeoutMs}ms)`)));
    }, timeoutMs);
    timer.unref?.();
    child.stdout!.on('data', (c: Buffer) => chunks.push(c));
    child.stderr!.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    child.on('error', (error) => done(() => reject(error)));
    child.on('close', (code) =>
      done(() => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(err.trim() || `git ${args[0]} failed (${code})`)))),
    );
    if (stdin) child.stdin!.end(stdin);
  });
}

export async function atomicWrite(absPath: string, data: Buffer): Promise<void> {
  await atomicWriteFile(absPath, data, { mkdir: true, sync: false });
}

export async function localBlobSha(absPath: string, relPath: string): Promise<string | null> {
  try {
    return gitBlobSha1(textBytes(relPath, await fs.readFile(absPath)));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** 唯一 `git status --porcelain -z` 路径解析器，正确跳过 R/C 记录后的第二个 NUL 旧路径，防止文件名错位 */
export function parseGitPorcelainPaths(stdout: string, opts?: { excludeDeleted?: boolean }): string[] {
  const records = stdout.split('\0').filter(Boolean);
  const paths: string[] = [];
  for (let i = 0; i < records.length; i++) {
    const code = records[i]!.slice(0, 2);
    const rel = records[i]!.slice(3);
    if (code.includes('R') || code.includes('C')) i += 1;
    if (rel && (!opts?.excludeDeleted || !code.includes('D'))) {
      paths.push(rel);
    }
  }
  return paths;
}

export async function applyIndexMutationOntoTree(
  repoRoot: string,
  baseCommit: string | null,
  mutation: { upsert?: Array<{ relPath: string; content: Buffer }>; remove?: string[] },
  message: string,
): Promise<{ commit: string; noop: boolean }> {
  const tmpIndex = path.join(os.tmpdir(), `walker-git-idx-${randomUUID()}`);
  const name = (await gitTry(repoRoot, ['config', 'user.name'])) || 'Walker Publisher';
  const email = (await gitTry(repoRoot, ['config', 'user.email'])) || 'walker@iwalk.pro';
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_INDEX_FILE: tmpIndex };
  try {
    if (baseCommit) await gitExec(repoRoot, ['read-tree', baseCommit], { env });
    for (const f of mutation.upsert ?? []) {
      const blob = (await gitSpawnBuf(repoRoot, ['hash-object', '-w', '--stdin'], f.content)).toString('utf8').trim();
      await gitExec(repoRoot, ['update-index', '--add', '--cacheinfo', `100644,${blob},${f.relPath}`], { env });
    }
    for (const relPath of mutation.remove ?? []) {
      await gitExec(repoRoot, ['update-index', '--force-remove', '--', relPath], { env });
    }
    const tree = (await gitExec(repoRoot, ['write-tree'], { env })).trim();
    if (baseCommit && (await gitTry(repoRoot, ['rev-parse', `${baseCommit}^{tree}`])) === tree) {
      return { commit: baseCommit, noop: true };
    }
    const args = baseCommit ? ['commit-tree', tree, '-p', baseCommit, '-m', message] : ['commit-tree', tree, '-m', message];
    return { commit: (await gitExec(repoRoot, args, { env })).trim(), noop: false };
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => undefined);
  }
}

export async function applyThreeWayContentSync(
  repoRoot: string,
  baseCommit: string,
  targetCommit: string,
  skip?: ReadonlySet<string>,
): Promise<{ updatedFiles: string[]; conflicts: ContentSyncConflictDetail[] }> {
  const tokens = (await gitExec(repoRoot, ['diff', '--name-status', '--no-renames', '-z', `${baseCommit}..${targetCommit}`, '--', 'content', 'public/uploads/media'])).split('\0').filter(Boolean);
  const updatedFiles: string[] = [];
  const conflicts: ContentSyncConflictDetail[] = [];

  for (let i = 0; i < tokens.length; i += 2) {
    const st = tokens[i] ?? '';
    let rel = tokens[i + 1] ?? '';
    if (st.startsWith('R') || st.startsWith('C')) { rel = tokens[i + 2] ?? rel; i += 1; }
    if (!rel || skip?.has(rel)) continue;

    const abs = path.join(repoRoot, rel);
    const baseBlob = await gitTry(repoRoot, ['rev-parse', `${baseCommit}:${rel}`]);
    const remoteBlob = await gitTry(repoRoot, ['rev-parse', `${targetCommit}:${rel}`]);
    const localBlob = await localBlobSha(abs, rel);
    if (localBlob === remoteBlob) continue;

    if (localBlob === baseBlob) {
      if (remoteBlob === null) await fs.rm(abs, { force: true });
      else await atomicWrite(abs, textBytes(rel, await gitSpawnBuf(repoRoot, ['cat-file', 'blob', remoteBlob])));
      updatedFiles.push(path.basename(rel));
    } else {
      conflicts.push({ slug: path.basename(rel).replace(/\.(md|mdx)$/i, ''), path: rel, localHash: localBlob ?? '', remoteHash: remoteBlob ?? '' });
    }
  }
  return { updatedFiles, conflicts };
}

export type RemoteTreeMutationPlan<T> =
  | { kind: 'done'; result: T }
  | {
      kind: 'commit';
      upsert?: Array<{ relPath: string; content: Buffer }>;
      remove?: string[];
      message: string;
      skipSyncPaths?: ReadonlySet<string>;
      onCommitted: (ctx: { remoteTip: string; localHead: string | null; commit: string; noop: boolean }) => Promise<T>;
    };

/**
 * 统一的无工作树远端树原子变更事务：
 * fetch -> 规划增量变更 -> 临时 GIT_INDEX_FILE 建提交 -> 推送（含 1 次 non-fast-forward 重试）
 * -> 更新远端追踪指针 -> 3-way 同步其他文件 -> 落盘本地目标 -> reset --mixed。
 */
export async function runRemoteTreeMutation<T>(options: {
  repoRoot: string;
  remote?: string;
  branch?: string;
  prepare: (ctx: { remoteTip: string; localHead: string | null }) => Promise<RemoteTreeMutationPlan<T>>;
  onError: (stage: 'fetch' | 'no-remote' | 'build' | 'push' | 'exhausted', detail: string) => T;
}): Promise<T> {
  const remote = options.remote ?? 'origin';
  const branch = options.branch ?? 'main';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await gitExec(options.repoRoot, ['fetch', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { timeout: 20_000 });
    } catch (e) {
      return options.onError('fetch', e instanceof Error ? e.message : String(e));
    }
    const remoteTip = await gitTry(options.repoRoot, ['rev-parse', `${remote}/${branch}`]);
    if (!remoteTip) return options.onError('no-remote', `${remote}/${branch}`);
    const localHead = await gitTry(options.repoRoot, ['rev-parse', 'HEAD']);

    const plan = await options.prepare({ remoteTip, localHead });
    if (plan.kind === 'done') return plan.result;

    let built: { commit: string; noop: boolean };
    try {
      built = await applyIndexMutationOntoTree(
        options.repoRoot,
        remoteTip,
        { upsert: plan.upsert, remove: plan.remove },
        plan.message,
      );
    } catch (e) {
      return options.onError('build', e instanceof Error ? e.message : String(e));
    }

    if (!built.noop) {
      try {
        await gitExec(options.repoRoot, ['push', remote, `${built.commit}:refs/heads/${branch}`], { timeout: 30_000 });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (attempt === 0 && /non-fast-forward|fetch first|rejected/i.test(msg)) continue;
        return options.onError('push', msg);
      }
    }

    await gitExec(options.repoRoot, ['update-ref', `refs/remotes/${remote}/${branch}`, built.commit]);
    const currentBranch = await gitTry(options.repoRoot, ['symbolic-ref', '--short', 'HEAD']);
    const onTargetBranch = currentBranch === branch;
    if (onTargetBranch && localHead && localHead !== remoteTip) {
      await applyThreeWayContentSync(options.repoRoot, localHead, remoteTip, plan.skipSyncPaths);
    }
    const result = await plan.onCommitted({ remoteTip, localHead, commit: built.commit, noop: built.noop });
    if (onTargetBranch) {
      await gitExec(options.repoRoot, ['reset', '--mixed', built.commit]);
    }
    return result;
  }

  return options.onError('exhausted', 'retry-exhausted');
}
