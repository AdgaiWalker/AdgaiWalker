/**
 * 内容路径解析（唯一实现）：
 * - resolveContentLogDir：content/log 目录（CONTENT_LOG_DIR > WALKER_CONTENT_REPO_DIR > cwd 探测）
 * - resolveArticleVersionsDir：content/versions 目录（ARTICLE_VERSIONS_DIR > CONTENT_LOG_DIR 姊妹目录 > WALKER_CONTENT_REPO_DIR > cwd 探测）
 * - resolveContentRepoRoot：内容 Git 仓根（WALKER_CONTENT_REPO_DIR > CONTENT_LOG_DIR 含 .git 的祖先 > pnpm-workspace.yaml 根）
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const CWD_CONTENT_LOG_CANDIDATES = ['content/log', '../../content/log', '../content/log'] as const;

function versionsSiblingOf(logDir: string): string {
  return path.join(path.dirname(logDir), 'versions');
}

export async function resolveContentLogDir(): Promise<string> {
  const fromEnv = process.env.CONTENT_LOG_DIR?.trim();
  if (fromEnv) {
    const p = path.resolve(fromEnv);
    await fs.access(p);
    return p;
  }
  const contentRepo = process.env.WALKER_CONTENT_REPO_DIR?.trim();
  if (contentRepo) {
    const p = path.resolve(contentRepo, 'content/log');
    await fs.access(p);
    return p;
  }
  for (const rel of CWD_CONTENT_LOG_CANDIDATES) {
    const c = path.resolve(process.cwd(), rel);
    try {
      await fs.access(c);
      return c;
    } catch {
      /* next */
    }
  }
  throw new Error('content-log-unavailable');
}

export async function resolveArticleVersionsDir(): Promise<string> {
  const fromEnv = process.env.ARTICLE_VERSIONS_DIR?.trim();
  if (fromEnv) {
    const p = path.resolve(fromEnv);
    await fs.mkdir(p, { recursive: true });
    return p;
  }

  // 内容目录被显式改道时，版本库必须跟着改道（测试隔离的硬前提）
  const contentLogOverride = process.env.CONTENT_LOG_DIR?.trim();
  if (contentLogOverride) {
    const versionsDir = versionsSiblingOf(path.resolve(contentLogOverride));
    await fs.mkdir(versionsDir, { recursive: true });
    return versionsDir;
  }

  const contentRepo = process.env.WALKER_CONTENT_REPO_DIR?.trim();
  if (contentRepo) {
    const versionsDir = path.resolve(contentRepo, 'content/versions');
    await fs.mkdir(versionsDir, { recursive: true });
    return versionsDir;
  }

  for (const rel of CWD_CONTENT_LOG_CANDIDATES) {
    const logDir = path.resolve(process.cwd(), rel);
    try {
      await fs.access(logDir);
      const versionsDir = versionsSiblingOf(logDir);
      await fs.mkdir(versionsDir, { recursive: true });
      return versionsDir;
    } catch {
      /* next */
    }
  }
  throw new Error('article-versions-dir-unavailable');
}

export function resolveContentRepoRoot(): string | null {
  const fromEnv = process.env.WALKER_CONTENT_REPO_DIR?.trim();
  if (fromEnv) {
    const resolved = path.resolve(fromEnv);
    return fsSync.existsSync(resolved) ? resolved : null;
  }

  const logOverride = process.env.CONTENT_LOG_DIR?.trim();
  if (logOverride) {
    const absLog = path.resolve(logOverride);
    if (path.basename(absLog) === 'log' && path.basename(path.dirname(absLog)) === 'content') {
      const candidate = path.dirname(path.dirname(absLog));
      if (fsSync.existsSync(path.join(candidate, '.git'))) return candidate;
    }
  }

  let dir: string | undefined = process.cwd();
  while (dir) {
    if (fsSync.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export async function resolveBoundContentRepo(subdir: 'log' | 'versions'): Promise<string | null> {
  const dir = await (subdir === 'log' ? resolveContentLogDir() : resolveArticleVersionsDir()).catch(() => null);
  const repoRoot = resolveContentRepoRoot();
  if (!repoRoot || !dir) return null;
  return path.resolve(dir) === path.resolve(repoRoot, `content/${subdir}`) ? repoRoot : null;
}
