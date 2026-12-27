/**
 * Goodloop（deepseek-bot-guide）无工作树 Git 原子提交通道：
 * - 复用 git-plumbing-core 的 runRemoteTreeMutation，支持 1 次 non-fast-forward 自动重试；
 * - 每次重试均从最新 remoteTip 读取 content/goodloop-tree.json 并重算变更，避免并发覆盖；
 * - 全程仅 execFile/spawn，零 shell 拼接，绝不污染工作区 .git/index。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeLf } from '@walker/shared/content';
import { validateGoodloopTree, type GoodloopTree } from '@walker/shared/goodloop';
import {
  atomicWrite,
  gitSpawnBuf,
  gitTry,
  runRemoteTreeMutation,
} from '../adapters/git-plumbing-core';
import { detectMdxComponents, extractDocTitle } from './goodloop-converter';

export const GOODLOOP_TREE_REL_PATH = 'content/goodloop-tree.json';

export interface GoodloopDocFileSnapshot {
  doc: string;
  relPath: string;
  ext: '.md' | '.mdx';
  raw: string;
  title: string;
  hasMdxComponents: boolean;
}

export interface GoodloopRepoSnapshot {
  tree: GoodloopTree;
  docsById: Map<string, GoodloopDocFileSnapshot>;
}

export async function isValidGoodloopRepoDir(repoRoot: string): Promise<boolean> {
  try {
    const stat = await fs.stat(repoRoot);
    if (!stat.isDirectory()) return false;
    const treeStat = await fs.stat(path.join(repoRoot, GOODLOOP_TREE_REL_PATH));
    if (!treeStat.isFile()) return false;
    const isGit = await gitTry(repoRoot, ['rev-parse', '--is-inside-work-tree']);
    return isGit === 'true';
  } catch {
    return false;
  }
}

export async function readLocalGoodloopDoc(
  repoRoot: string,
  doc: string,
): Promise<GoodloopDocFileSnapshot | null> {
  for (const ext of ['.md', '.mdx'] as const) {
    const relPath = `docs/${doc}${ext}`;
    try {
      const raw = normalizeLf(await fs.readFile(path.join(repoRoot, relPath), 'utf8'));
      return {
        doc,
        relPath,
        ext,
        raw,
        title: extractDocTitle(raw, doc),
        hasMdxComponents: detectMdxComponents(raw, ext === '.mdx'),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return null;
}

export async function readGoodloopRepoSnapshot(repoRoot: string): Promise<GoodloopRepoSnapshot> {
  const rawTree = await fs.readFile(path.join(repoRoot, GOODLOOP_TREE_REL_PATH), 'utf8');
  const parsed: unknown = JSON.parse(rawTree);
  const check = validateGoodloopTree(parsed);
  if (!check.ok) {
    throw new Error(`goodloop-tree.json 结构无效：${check.errors.join('；')}`);
  }
  const tree = parsed as GoodloopTree;
  const docsById = new Map<string, GoodloopDocFileSnapshot>();
  await Promise.all(
    check.docs.map(async (doc) => {
      const snap = await readLocalGoodloopDoc(repoRoot, doc);
      if (snap) docsById.set(doc, snap);
    }),
  );
  return { tree, docsById };
}

export async function readRemoteGoodloopTree(
  repoRoot: string,
  remoteTip: string,
): Promise<GoodloopTree> {
  const blob = await gitTry(repoRoot, ['rev-parse', `${remoteTip}:${GOODLOOP_TREE_REL_PATH}`]);
  if (!blob) {
    throw new Error(`远端仓库缺少 ${GOODLOOP_TREE_REL_PATH}`);
  }
  const raw = (await gitSpawnBuf(repoRoot, ['cat-file', 'blob', blob])).toString('utf8');
  const parsed: unknown = JSON.parse(raw);
  const check = validateGoodloopTree(parsed);
  if (!check.ok) {
    throw new Error(`远端 goodloop-tree.json 结构无效：${check.errors.join('；')}`);
  }
  return parsed as GoodloopTree;
}

export async function readGoodloopDocFromRef(
  repoRoot: string,
  ref: string,
  doc: string,
): Promise<GoodloopDocFileSnapshot | null> {
  for (const ext of ['.md', '.mdx'] as const) {
    const relPath = `docs/${doc}${ext}`;
    const blob = await gitTry(repoRoot, ['rev-parse', `${ref}:${relPath}`]);
    if (!blob) continue;
    const raw = normalizeLf((await gitSpawnBuf(repoRoot, ['cat-file', 'blob', blob])).toString('utf8'));
    return {
      doc,
      relPath,
      ext,
      raw,
      title: extractDocTitle(raw, doc),
      hasMdxComponents: detectMdxComponents(raw, ext === '.mdx'),
    };
  }
  return null;
}

export async function readGoodloopRepoSnapshotFromRef(
  repoRoot: string,
  ref: string,
): Promise<GoodloopRepoSnapshot> {
  const tree = await readRemoteGoodloopTree(repoRoot, ref);
  const check = validateGoodloopTree(tree);
  const docsById = new Map<string, GoodloopDocFileSnapshot>();
  await Promise.all(
    check.docs.map(async (doc) => {
      const snap = await readGoodloopDocFromRef(repoRoot, ref, doc);
      if (snap) docsById.set(doc, snap);
    }),
  );
  return { tree, docsById };
}

/**
 * 优先从远端最新跟踪分支读取只读快照（零工作树污染），离线或无远端时平滑回退本地磁盘快照。
 */
export async function readFreshGoodloopRepoSnapshot(
  repoRoot: string,
  options?: { remote?: string; branch?: string; fetch?: boolean; fetchTimeoutMs?: number },
): Promise<GoodloopRepoSnapshot> {
  const remote = options?.remote ?? 'origin';
  const branch = options?.branch ?? 'main';
  const remoteUrl = await gitTry(repoRoot, ['remote', 'get-url', remote]);
  if (remoteUrl) {
    if (options?.fetch !== false) {
      try {
        await gitSpawnBuf(
          repoRoot,
          ['fetch', '--no-tags', remote, branch],
          undefined,
          options?.fetchTimeoutMs ?? 5_000,
        );
      } catch {
        // 离线或临时网络波动时静默降级，避免阻断后台查看
      }
    }
    const remoteTip = await gitTry(repoRoot, ['rev-parse', `refs/remotes/${remote}/${branch}`]);
    if (remoteTip) {
      try {
        return await readGoodloopRepoSnapshotFromRef(repoRoot, remoteTip);
      } catch {
        // 远端树不可读时回退本地工作树
      }
    }
  }
  return readGoodloopRepoSnapshot(repoRoot);
}

export async function remoteFileExists(
  repoRoot: string,
  remoteTip: string,
  relPath: string,
): Promise<boolean> {
  return (await gitTry(repoRoot, ['rev-parse', `${remoteTip}:${relPath}`])) !== null;
}

export function serializeGoodloopTree(tree: GoodloopTree): string {
  return `${JSON.stringify(tree, null, 2)}\n`;
}

export interface GoodloopAtomicCommitPlan<T> {
  upsert: Array<{ relPath: string; content: string }>;
  remove?: string[];
  message: string;
  meta: T;
}

export type GoodloopAtomicMutationOutcome<T> =
  | { ok: true; commit: string; noop: boolean; meta: T }
  | { ok: false; code: string; status: number; error: string };

export async function runGoodloopAtomicMutation<T>(options: {
  repoRoot: string;
  remote?: string;
  branch?: string;
  planFromRemote: (ctx: {
    remoteTip: string;
    tree: GoodloopTree;
  }) => Promise<
    | { kind: 'commit'; plan: GoodloopAtomicCommitPlan<T> }
    | { kind: 'abort'; code: string; status: number; error: string }
  >;
}): Promise<GoodloopAtomicMutationOutcome<T>> {
  return runRemoteTreeMutation<GoodloopAtomicMutationOutcome<T>>({
    repoRoot: options.repoRoot,
    remote: options.remote,
    branch: options.branch,
    prepare: async ({ remoteTip }) => {
      let remoteTree: GoodloopTree;
      try {
        remoteTree = await readRemoteGoodloopTree(options.repoRoot, remoteTip);
      } catch (error) {
        return {
          kind: 'done',
          result: {
            ok: false,
            code: 'goodloop-tree-invalid',
            status: 500,
            error: error instanceof Error ? error.message : String(error),
          },
        };
      }

      const decision = await options.planFromRemote({ remoteTip, tree: remoteTree });
      if (decision.kind === 'abort') {
        return {
          kind: 'done',
          result: {
            ok: false,
            code: decision.code,
            status: decision.status,
            error: decision.error,
          },
        };
      }

      const upsertBytes = decision.plan.upsert.map((file) => ({
        relPath: file.relPath,
        content: Buffer.from(normalizeLf(file.content), 'utf8'),
      }));
      const removePaths = decision.plan.remove ?? [];
      const touched = new Set<string>([
        ...upsertBytes.map((f) => f.relPath),
        ...removePaths,
      ]);

      return {
        kind: 'commit',
        upsert: upsertBytes,
        remove: removePaths,
        message: decision.plan.message,
        skipSyncPaths: touched,
        onCommitted: async ({ commit, noop }) => {
          for (const file of upsertBytes) {
            await atomicWrite(path.join(options.repoRoot, file.relPath), file.content);
          }
          for (const relPath of removePaths) {
            await fs.rm(path.join(options.repoRoot, relPath), { force: true });
          }
          return { ok: true, commit, noop, meta: decision.plan.meta };
        },
      };
    },
    onError: (stage, detail) => {
      const status = stage === 'exhausted' ? 409 : 502;
      const code = stage === 'exhausted' ? 'goodloop-push-conflict' : `goodloop-git-${stage}`;
      return { ok: false, code, status, error: `Goodloop Git ${stage} 失败：${detail}` };
    },
  });
}
