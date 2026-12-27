/**
 * 无工作树 Git 内容通道（Gate 1）：单篇原子发布 + 3-way 安全拉取 + drafts 草稿备份。
 * 全程 execFile/spawn 无 shell；不碰工作区 .git/index；推送失败零磁盘污染。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  appendArticleVersion,
  isArticleVersionIndex,
  isValidContentSlug,
  normalizeLf,
  removeArticleVersionTag,
  upsertCurrentArticleVersion,
  type ArticleVersionIndex,
} from '@walker/shared/content';
import { isSecondaryLocale, type SecondaryLocale } from '@walker/shared/i18n';
import { extractLocalMediaFiles } from '@walker/shared/media';
import type { ContentDraftBackupResult, ContentSyncPullResult } from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import {
  applyIndexMutationOntoTree,
  applyThreeWayContentSync,
  atomicWrite,
  gitBlobSha1,
  gitExec,
  gitSpawnBuf,
  gitTry,
  parseGitPorcelainPaths,
  runRemoteTreeMutation,
  textBytes,
} from './git-plumbing-core';

export interface PublishSingleArticleInput {
  repoRoot: string;
  slug: string;
  ext: '.md' | '.mdx';
  rawContent: string;
  versionNote?: string | null;
  releaseId: string;
  publishedAt?: string;
  remote?: string;
  branch?: string;
}

export interface PublishSingleArticleResult {
  ok: boolean;
  commit?: string;
  conflict?: boolean;
  remoteContent?: string;
  error?: string;
  noop?: boolean;
}

export interface DeleteSingleArticleInput {
  repoRoot: string;
  slug: string;
  ext: '.md' | '.mdx';
  remote?: string;
  branch?: string;
}

export interface DeleteSingleArticleResult {
  ok: boolean;
  scope: 'local-draft' | 'remote';
  commit?: string;
  conflict?: boolean;
  remoteContent?: string;
  error?: string;
}

export interface DiscardLocalDraftResult {
  ok: boolean;
  restoredRaw?: string;
  error?: string;
}

export interface CommitMultipleContentFilesInput {
  repoRoot: string;
  files: Array<{ slug: string; ext: '.md' | '.mdx'; rawContent: string }>;
  message: string;
  remote?: string;
  branch?: string;
}

export interface CommitMultipleContentFilesResult {
  ok: boolean;
  commit?: string;
  conflict?: boolean;
  conflictSlug?: string;
  remoteContent?: string;
  error?: string;
  noop?: boolean;
}

function mapRemoteTreeError(
  stage: 'fetch' | 'no-remote' | 'build' | 'push' | 'exhausted',
  detail: string,
  action = '提交',
): { ok: false; error: string } {
  if (stage === 'fetch') return { ok: false, error: `fetch 失败：${detail}` };
  if (stage === 'no-remote') return { ok: false, error: `找不到远端分支 ${detail}` };
  if (stage === 'build') return { ok: false, error: `构造${action}提交失败：${detail}` };
  if (stage === 'push') return { ok: false, error: `推送${action === '提交' ? '' : action}失败：${detail}` };
  return { ok: false, error: `${action === '提交' ? '推送' : `${action}推送`}并发重试耗尽，请重试` };
}

async function checkRemotePathConflict(input: {
  repoRoot: string;
  localHead: string | null;
  remoteTip: string;
  relPath: string;
  localTargetBlob?: string;
}): Promise<{ conflicted: true; remoteContent: string } | { conflicted: false; baseBlob: string | null; remoteBlob: string | null }> {
  const baseBlob = input.localHead ? await gitTry(input.repoRoot, ['rev-parse', `${input.localHead}:${input.relPath}`]) : null;
  const remoteBlob = await gitTry(input.repoRoot, ['rev-parse', `${input.remoteTip}:${input.relPath}`]);
  if (remoteBlob !== null && remoteBlob !== baseBlob && (input.localTargetBlob === undefined || remoteBlob !== input.localTargetBlob)) {
    const remoteContent = normalizeLf((await gitSpawnBuf(input.repoRoot, ['cat-file', 'blob', remoteBlob])).toString('utf8'));
    return { conflicted: true, remoteContent };
  }
  return { conflicted: false, baseBlob, remoteBlob };
}

async function readRemoteVersionIndex(
  repoRoot: string,
  remoteTip: string,
  idxRel: string,
): Promise<{ exists: boolean; index: ArticleVersionIndex | null }> {
  const remoteIdxBlob = await gitTry(repoRoot, ['rev-parse', `${remoteTip}:${idxRel}`]);
  if (!remoteIdxBlob) return { exists: false, index: null };
  try {
    const parsed = JSON.parse((await gitSpawnBuf(repoRoot, ['cat-file', 'blob', remoteIdxBlob])).toString('utf8')) as unknown;
    return { exists: true, index: isArticleVersionIndex(parsed) ? parsed : null };
  } catch {
    return { exists: true, index: null };
  }
}

export function removeRemoteVersionTag(input: {
  repoRoot: string; slug: string; version: number; remote?: string; branch?: string;
}): Promise<{ ok: boolean; index?: ArticleVersionIndex; commit?: string; error?: string; code?: string }> {
  const idxRel = `content/versions/${input.slug}/index.json`;
  return runRemoteTreeMutation<{ ok: boolean; index?: ArticleVersionIndex; commit?: string; error?: string; code?: string }>({
    repoRoot: input.repoRoot,
    remote: input.remote,
    branch: input.branch,
    prepare: async ({ remoteTip }) => {
      const remoteIdx = await readRemoteVersionIndex(input.repoRoot, remoteTip, idxRel);
      if (!remoteIdx.exists) return { kind: 'done', result: { ok: false, code: 'article-version-not-found', error: '找不到该版本' } };
      if (!remoteIdx.index) return { kind: 'done', result: { ok: false, code: 'article-version-index-invalid', error: '版本索引损坏' } };
      let nextIdx: ArticleVersionIndex;
      try { nextIdx = removeArticleVersionTag(remoteIdx.index, input.version); }
      catch (e) {
        const code = e instanceof Error ? e.message : '';
        return { kind: 'done', result: { ok: false, code, error: code === 'cannot-remove-only-version' ? '至少需保留一个基础版本' : '找不到该版本' } };
      }
      const idxBytes = Buffer.from(`${JSON.stringify(nextIdx, null, 2)}\n`, 'utf8');
      return {
        kind: 'commit',
        upsert: [{ relPath: idxRel, content: idxBytes }],
        message: `content: 删除 ${input.slug} 测试版本标签 v${input.version}`,
        skipSyncPaths: new Set([idxRel]),
        onCommitted: async ({ commit }) => {
          await atomicWrite(path.join(input.repoRoot, idxRel), idxBytes);
          return { ok: true, index: nextIdx, commit };
        },
      };
    },
    onError: mapRemoteTreeError,
  });
}

export async function isTrackedInHead(repoRoot: string, slug: string, ext: '.md' | '.mdx'): Promise<boolean> {
  return (await gitTry(repoRoot, ['rev-parse', '--verify', `HEAD:content/log/${slug}${ext}`])) !== null;
}

export async function isTranslationTrackedInHead(
  repoRoot: string,
  slug: string,
  locale: SecondaryLocale,
): Promise<boolean> {
  if (!isValidContentSlug(slug) || !isSecondaryLocale(locale)) return false;
  return (await gitTry(repoRoot, ['rev-parse', '--verify', `HEAD:content/log/${locale}/${slug}.md`])) !== null;
}

async function collectReferencedLocalMediaForCommit(
  repoRoot: string,
  remoteTip: string,
  normRaw: string,
): Promise<{ ok: true; files: Array<{ relPath: string; content: Buffer }> } | { ok: false; missing: string }> {
  const filenames = extractLocalMediaFiles(normRaw);
  const files: Array<{ relPath: string; content: Buffer }> = [];
  for (const filename of filenames) {
    const relPath = `public/uploads/media/${filename}`;
    const absPath = path.join(repoRoot, relPath);
    const remoteBlob = await gitTry(repoRoot, ['rev-parse', `${remoteTip}:${relPath}`]);
    try {
      const bytes = await fs.readFile(absPath);
      if (remoteBlob !== gitBlobSha1(bytes)) {
        files.push({ relPath, content: bytes });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        if (!remoteBlob) return { ok: false, missing: filename };
        continue;
      }
      throw err;
    }
  }
  return { ok: true, files };
}

export function publishSingleTranslation(input: {
  repoRoot: string;
  slug: string;
  locale: SecondaryLocale;
  rawContent: string;
  remote?: string;
  branch?: string;
}): Promise<PublishSingleArticleResult> {
  if (!isValidContentSlug(input.slug) || !isSecondaryLocale(input.locale)) {
    return Promise.resolve({ ok: false, error: '译文目标路径非法' });
  }
  const targetRel = `content/log/${input.locale}/${input.slug}.md`;
  const normRaw = normalizeLf(input.rawContent);
  const targetBytes = Buffer.from(normRaw, 'utf8');
  const localTargetBlob = gitBlobSha1(targetBytes);

  return runRemoteTreeMutation<PublishSingleArticleResult>({
    repoRoot: input.repoRoot,
    remote: input.remote,
    branch: input.branch,
    prepare: async ({ remoteTip, localHead }) => {
      const conflict = await checkRemotePathConflict({
        repoRoot: input.repoRoot,
        localHead,
        remoteTip,
        relPath: targetRel,
        localTargetBlob,
      });
      if (conflict.conflicted) {
        return {
          kind: 'done',
          result: {
            ok: false,
            conflict: true,
            remoteContent: conflict.remoteContent,
            error: `远端已修改 ${targetRel}，请先同步核对后再发布（未覆盖远端版本）`,
          },
        };
      }
      const mediaBundle = await collectReferencedLocalMediaForCommit(input.repoRoot, remoteTip, normRaw);
      if (!mediaBundle.ok) {
        return {
          kind: 'done',
          result: {
            ok: false,
            error: `译文引用的本地图片不存在：/uploads/media/${mediaBundle.missing}`,
          },
        };
      }
      const staged = [{ relPath: targetRel, content: targetBytes }, ...mediaBundle.files];
      return {
        kind: 'commit',
        upsert: staged,
        message: `content(${input.locale}): 发布 ${input.slug} 译文`,
        skipSyncPaths: new Set(staged.map((f) => f.relPath)),
        onCommitted: async ({ commit, noop }) => {
          await atomicWrite(path.join(input.repoRoot, targetRel), targetBytes);
          return { ok: true, commit, noop };
        },
      };
    },
    onError: mapRemoteTreeError,
  });
}

export function deleteSingleTranslation(input: {
  repoRoot: string;
  slug: string;
  locale: SecondaryLocale;
  remote?: string;
  branch?: string;
}): Promise<DeleteSingleArticleResult> {
  if (!isValidContentSlug(input.slug) || !isSecondaryLocale(input.locale)) {
    return Promise.resolve({ ok: false, scope: 'local-draft', error: '译文目标路径非法' });
  }
  const targetRel = `content/log/${input.locale}/${input.slug}.md`;
  const targetAbs = path.join(input.repoRoot, targetRel);

  return runRemoteTreeMutation<DeleteSingleArticleResult>({
    repoRoot: input.repoRoot,
    remote: input.remote,
    branch: input.branch,
    prepare: async ({ remoteTip, localHead }) => {
      const conflict = await checkRemotePathConflict({
        repoRoot: input.repoRoot,
        localHead,
        remoteTip,
        relPath: targetRel,
      });
      if (conflict.conflicted) {
        return {
          kind: 'done',
          result: {
            ok: false,
            scope: 'remote',
            conflict: true,
            remoteContent: conflict.remoteContent,
            error: `远端已修改 ${targetRel}，请先同步核对后再删除`,
          },
        };
      }
      if (conflict.baseBlob === null && conflict.remoteBlob === null) {
        await fs.rm(targetAbs, { force: true });
        return { kind: 'done', result: { ok: true, scope: 'local-draft' } };
      }
      return {
        kind: 'commit',
        remove: [targetRel],
        message: `content(${input.locale}): 删除 ${input.slug} 译文`,
        skipSyncPaths: new Set([targetRel]),
        onCommitted: async ({ commit }) => {
          await fs.rm(targetAbs, { force: true });
          return { ok: true, scope: 'remote', commit };
        },
      };
    },
    onError: (stage, detail) => ({ ...mapRemoteTreeError(stage, detail, '删除'), scope: 'remote' }),
  });
}

export async function discardLocalDraft(input: { repoRoot: string; slug: string; ext: '.md' | '.mdx' }): Promise<DiscardLocalDraftResult> {
  const targetRel = `content/log/${input.slug}${input.ext}`;
  const blob = await gitTry(input.repoRoot, ['rev-parse', '--verify', `HEAD:${targetRel}`]);
  if (!blob) return { ok: false, error: '该文章尚未进入 Git 版本库，无法还原线上版' };
  const restored = normalizeLf((await gitSpawnBuf(input.repoRoot, ['cat-file', 'blob', blob])).toString('utf8'));
  await atomicWrite(path.join(input.repoRoot, targetRel), Buffer.from(restored, 'utf8'));
  return { ok: true, restoredRaw: restored };
}

export function publishSingleArticle(input: PublishSingleArticleInput): Promise<PublishSingleArticleResult> {
  const targetRel = `content/log/${input.slug}${input.ext}`;
  const normRaw = normalizeLf(input.rawContent);
  const targetBytes = Buffer.from(normRaw, 'utf8');
  const localTargetBlob = gitBlobSha1(targetBytes);
  const trimmedNote = typeof input.versionNote === 'string' ? input.versionNote.trim() : '';
  const publishedAt = input.publishedAt ?? new Date().toISOString();

  return runRemoteTreeMutation<PublishSingleArticleResult>({
    repoRoot: input.repoRoot,
    remote: input.remote,
    branch: input.branch,
    prepare: async ({ remoteTip, localHead }) => {
      const conflict = await checkRemotePathConflict({
        repoRoot: input.repoRoot,
        localHead,
        remoteTip,
        relPath: targetRel,
        localTargetBlob,
      });
      if (conflict.conflicted) {
        return {
          kind: 'done',
          result: { ok: false, conflict: true, remoteContent: conflict.remoteContent, error: `远端已修改 ${targetRel}，请先同步核对后再发布（未覆盖远端版本）` },
        };
      }

      const mediaBundle = await collectReferencedLocalMediaForCommit(input.repoRoot, remoteTip, normRaw);
      if (!mediaBundle.ok) {
        return {
          kind: 'done',
          result: {
            ok: false,
            error: `正文引用的本地图片不存在：/uploads/media/${mediaBundle.missing}`,
          },
        };
      }

      const idxRel = `content/versions/${input.slug}/index.json`;
      const existingIdx = (await readRemoteVersionIndex(input.repoRoot, remoteTip, idxRel)).index ?? { slug: input.slug, versions: [] };

      const contentHash = sha256Hex(normRaw);
      const nextIdx = trimmedNote
        ? appendArticleVersion(existingIdx, { contentHash, note: trimmedNote, publishedAt, releaseId: input.releaseId })
        : upsertCurrentArticleVersion(existingIdx, { contentHash, publishedAt, releaseId: input.releaseId });
      const staged: Array<{ relPath: string; content: Buffer }> = [
        { relPath: targetRel, content: targetBytes },
        ...mediaBundle.files,
      ];
      const blobRel = nextIdx ? `content/versions/blobs/${contentHash}.md` : null;
      const idxBytes = nextIdx ? Buffer.from(`${JSON.stringify(nextIdx, null, 2)}\n`, 'utf8') : null;
      if (blobRel && idxBytes) staged.push({ relPath: idxRel, content: idxBytes }, { relPath: blobRel, content: targetBytes });

      return {
        kind: 'commit',
        upsert: staged,
        message: trimmedNote ? `content: 发布 ${input.slug} (${trimmedNote})` : `content: 更新 ${input.slug}`,
        skipSyncPaths: new Set(staged.map((f) => f.relPath)),
        onCommitted: async ({ commit, noop }) => {
          await atomicWrite(path.join(input.repoRoot, targetRel), targetBytes);
          if (blobRel && idxBytes) {
            await atomicWrite(path.join(input.repoRoot, idxRel), idxBytes);
            await atomicWrite(path.join(input.repoRoot, blobRel), targetBytes);
          }
          return { ok: true, commit, noop };
        },
      };
    },
    onError: mapRemoteTreeError,
  });
}

export async function commitMultipleContentFiles(
  input: CommitMultipleContentFilesInput,
): Promise<CommitMultipleContentFilesResult> {
  if (input.files.length === 0) return { ok: true, noop: true };
  const prepared = input.files.map((file) => {
    const relPath = `content/log/${file.slug}${file.ext}`;
    const bytes = Buffer.from(normalizeLf(file.rawContent), 'utf8');
    return { slug: file.slug, relPath, bytes, localTargetBlob: gitBlobSha1(bytes) };
  });

  return runRemoteTreeMutation<CommitMultipleContentFilesResult>({
    repoRoot: input.repoRoot,
    remote: input.remote,
    branch: input.branch,
    prepare: async ({ remoteTip, localHead }) => {
      for (const item of prepared) {
        const conflict = await checkRemotePathConflict({
          repoRoot: input.repoRoot,
          localHead,
          remoteTip,
          relPath: item.relPath,
          localTargetBlob: item.localTargetBlob,
        });
        if (conflict.conflicted) {
          return {
            kind: 'done',
            result: {
              ok: false,
              conflict: true,
              conflictSlug: item.slug,
              remoteContent: conflict.remoteContent,
              error: `远端已修改 ${item.relPath}，请先同步核对后再批量提交（整批未写入）`,
            },
          };
        }
      }
      return {
        kind: 'commit',
        upsert: prepared.map((item) => ({ relPath: item.relPath, content: item.bytes })),
        message: input.message,
        skipSyncPaths: new Set(prepared.map((item) => item.relPath)),
        onCommitted: async ({ commit, noop }) => {
          for (const item of prepared) {
            await atomicWrite(path.join(input.repoRoot, item.relPath), item.bytes);
          }
          return { ok: true, commit, noop };
        },
      };
    },
    onError: mapRemoteTreeError,
  });
}

/**
 * 无工作树对称删除：
 * - 从未推入远端的纯草稿仅清理工作区；
 * - 已进远端的文章原子提交删除 content/log/<slug>.<ext> 并推送 main，保留 content/versions/<slug> 不可变历史；
 * - 远端已先行修改该文时返回 conflict: true 拒绝静默覆盖。
 */
export function deleteSingleArticle(input: DeleteSingleArticleInput): Promise<DeleteSingleArticleResult> {
  const targetRel = `content/log/${input.slug}${input.ext}`;
  const targetAbs = path.join(input.repoRoot, targetRel);

  return runRemoteTreeMutation<DeleteSingleArticleResult>({
    repoRoot: input.repoRoot,
    remote: input.remote,
    branch: input.branch,
    prepare: async ({ remoteTip, localHead }) => {
      const conflict = await checkRemotePathConflict({
        repoRoot: input.repoRoot,
        localHead,
        remoteTip,
        relPath: targetRel,
      });
      if (conflict.conflicted) {
        return {
          kind: 'done',
          result: { ok: false, scope: 'remote', conflict: true, remoteContent: conflict.remoteContent, error: `远端已修改 ${targetRel}，请先同步核对后再删除` },
        };
      }
      if (conflict.baseBlob === null && conflict.remoteBlob === null) {
        await fs.rm(targetAbs, { force: true });
        return { kind: 'done', result: { ok: true, scope: 'local-draft' } };
      }
      return {
        kind: 'commit',
        remove: [targetRel],
        message: `content: 下架并删除 ${input.slug}`,
        skipSyncPaths: new Set([targetRel]),
        onCommitted: async ({ commit }) => {
          await fs.rm(targetAbs, { force: true });
          return { ok: true, scope: 'remote', commit };
        },
      };
    },
    onError: (stage, detail) => ({ ...mapRemoteTreeError(stage, detail, '删除'), scope: 'remote' }),
  });
}

export interface RemoteSyncStatus {
  headCommit: string | null;
  remoteCommit: string | null;
  behind: number;
  ahead: number;
  incomingFiles: string[];
  dirtyFiles: string[];
}

export async function fetchRemoteMain(repoRoot: string): Promise<void> {
  await gitExec(repoRoot, ['fetch', 'origin', 'main'], { timeout: 15_000 });
}

export async function inspectRemoteSyncStatus(repoRoot: string): Promise<RemoteSyncStatus> {
  const [headRaw, remoteCommit] = await Promise.all([
    gitExec(repoRoot, ['rev-parse', 'HEAD']),
    gitTry(repoRoot, ['rev-parse', 'origin/main']),
  ]);
  const headCommit = headRaw.trim() || null;

  let behind = 0;
  let ahead = 0;
  let incomingFiles: string[] = [];

  if (headCommit && remoteCommit) {
    const [behindRaw, aheadRaw, diffRaw] = await Promise.all([
      gitTry(repoRoot, ['rev-list', '--count', 'HEAD..origin/main']),
      gitTry(repoRoot, ['rev-list', '--count', 'origin/main..HEAD']),
      gitTry(repoRoot, ['diff', '--name-only', 'HEAD..origin/main', '--', 'content/log']),
    ]);
    behind = parseInt(behindRaw || '0', 10) || 0;
    ahead = parseInt(aheadRaw || '0', 10) || 0;
    incomingFiles = (diffRaw ?? '')
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean)
      .map((f) => path.basename(f));
  }

  const dirtyStdout = await gitExec(repoRoot, ['status', '--porcelain', '-z', '--', 'content/log']).catch(() => '');
  const dirtyFiles = parseGitPorcelainPaths(dirtyStdout).map((file) => path.basename(file));

  return { headCommit, remoteCommit, behind, ahead, incomingFiles, dirtyFiles };
}

export async function syncFromRemote(input: { repoRoot: string; remote?: string; branch?: string }): Promise<ContentSyncPullResult> {
  const remote = input.remote ?? 'origin';
  const branch = input.branch ?? 'main';
  try {
    await gitExec(input.repoRoot, ['fetch', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { timeout: 20_000 });
  } catch (e) {
    return { ok: false, pulledCommits: 0, incomingFiles: [], message: `无法连接 GitHub 拉取更新：${e instanceof Error ? e.message : String(e)}` };
  }
  const currentBranch = await gitTry(input.repoRoot, ['symbolic-ref', '--short', 'HEAD']);
  if (currentBranch !== branch) {
    return {
      ok: false,
      pulledCommits: 0,
      incomingFiles: [],
      message: `当前处于非主分支（${currentBranch || 'detached'}），拒绝自动 reset 工作区，请先切回 ${branch}`,
    };
  }
  const localHead = await gitTry(input.repoRoot, ['rev-parse', 'HEAD']);
  const remoteTip = await gitTry(input.repoRoot, ['rev-parse', `${remote}/${branch}`]);
  if (!localHead || !remoteTip) return { ok: false, pulledCommits: 0, incomingFiles: [], message: 'Git 分支引用不完整，无法同步' };
  if (localHead === remoteTip) return { ok: true, pulledCommits: 0, incomingFiles: [], message: '当前已是最新，无待拉取提交' };

  const ahead = parseInt((await gitTry(input.repoRoot, ['rev-list', '--count', `${remoteTip}..${localHead}`])) || '0', 10) || 0;
  if (ahead > 0) return { ok: false, pulledCommits: 0, incomingFiles: [], message: `本地存在 ${ahead} 个未推送提交，与远端分叉，拒绝自动覆盖` };

  const behind = parseInt((await gitTry(input.repoRoot, ['rev-list', '--count', `${localHead}..${remoteTip}`])) || '0', 10) || 0;
  const { updatedFiles, conflicts } = await applyThreeWayContentSync(input.repoRoot, localHead, remoteTip);
  await gitExec(input.repoRoot, ['reset', '--mixed', remoteTip]);

  if (conflicts.length > 0) {
    return {
      ok: false, pulledCommits: behind, incomingFiles: updatedFiles, conflicts,
      message: `已同步 ${updatedFiles.length} 篇无冲突更新；检测到 ${conflicts.length} 篇同篇冲突（${conflicts.map((c) => c.slug).join('、')}），已保留本地草稿`,
    };
  }
  const preview = updatedFiles.slice(0, 3).join('、') + (updatedFiles.length > 3 ? ` 等共 ${updatedFiles.length} 篇` : '');
  return {
    ok: true, pulledCommits: behind, incomingFiles: updatedFiles,
    message: updatedFiles.length > 0 ? `已成功从 GitHub 同步 ${behind} 个提交，更新：${preview}` : `已成功从 GitHub 同步 ${behind} 个提交`,
  };
}

export async function backupDraftsToBranch(input: {
  repoRoot: string;
  remote?: string;
  draftBranch?: string;
  mainBranch?: string;
}): Promise<ContentDraftBackupResult> {
  const remote = input.remote ?? 'origin';
  const draftBranch = input.draftBranch ?? 'drafts';
  const mainBranch = input.mainBranch ?? 'main';
  const rawStatus = await gitExec(input.repoRoot, ['status', '--porcelain', '-z', '--', 'content/log']);
  const dirtyPaths = parseGitPorcelainPaths(rawStatus, { excludeDeleted: true });
  if (dirtyPaths.length === 0) {
    return { ok: true, branch: draftBranch, commit: null, backedUpFiles: [], message: '当前没有未发布的草稿需要备份' };
  }

  await gitTry(input.repoRoot, ['fetch', remote, `+refs/heads/${draftBranch}:refs/remotes/${remote}/${draftBranch}`]);
  const parent = (await gitTry(input.repoRoot, ['rev-parse', `${remote}/${draftBranch}`]))
    ?? (await gitTry(input.repoRoot, ['rev-parse', `${remote}/${mainBranch}`]))
    ?? (await gitTry(input.repoRoot, ['rev-parse', 'HEAD']));

  const files = await Promise.all(
    dirtyPaths.map(async (relPath) => ({ relPath, content: textBytes(relPath, await fs.readFile(path.join(input.repoRoot, relPath))) })),
  );
  try {
    const { commit, noop } = await applyIndexMutationOntoTree(
      input.repoRoot, parent, { upsert: files }, `drafts: 备份 ${dirtyPaths.length} 篇草稿 (${new Date().toISOString().slice(0, 16)}Z)`,
    );
    if (!noop) {
      await gitExec(input.repoRoot, ['push', remote, `${commit}:refs/heads/${draftBranch}`], { timeout: 25_000 });
      await gitExec(input.repoRoot, ['update-ref', `refs/remotes/${remote}/${draftBranch}`, commit]);
    }
    return {
      ok: true, branch: draftBranch, commit, backedUpFiles: dirtyPaths,
      message: noop ? `草稿已在 ${draftBranch} 分支为最新备份` : `已将 ${dirtyPaths.length} 篇草稿备份到 GitHub ${draftBranch} 分支`,
    };
  } catch (e) {
    return { ok: false, branch: draftBranch, commit: null, backedUpFiles: [], message: `草稿备份失败：${e instanceof Error ? e.message : String(e)}` };
  }
}
