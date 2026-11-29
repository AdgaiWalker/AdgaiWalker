/**
 * 文件系统文章版本库 — GitHub Release Tag 模型。
 *
 * 布局：
 *   content/versions/<slug>/index.json   —— 版本 Tag 索引（投影，可按里程碑或原地更新）
 *   content/versions/blobs/<hash>.md     —— 正文 blob（内容寻址只写一次，永不删改）
 *
 * 纪律：
 * - blob 用 'wx' 标志写入：已存在即跳过（内容寻址幂等），绝不覆盖、绝不删除。
 * - index.json 用临时文件 + rename 原子替换。
 * - 并发安全：per-slug 进程内串行锁（与 FsContentFileRepository 同一模式）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  appendArticleVersion,
  isArticleVersionIndex,
  isContentSha256,
  isValidContentSlug,
  normalizeLf,
  removeArticleVersionTag,
  upsertCurrentArticleVersion,
  verifyArticleVersionIndex,
  type ArticleVersionIndex,
} from '@walker/shared';
import { sha256Hex } from '../common/crypto';
import { atomicWriteFile, createKeyedLock } from '../common/fs-atomic';
import { ApiError } from '../common/http-error';
import type { ArticleVersionStorePort } from '../ports/article-version-store.port';
import { resolveArticleVersionsDir } from './article-versions-dir';

const withVersionLock = createKeyedLock();

export class FsArticleVersionStore implements ArticleVersionStorePort {
  async readIndex(slug: string): Promise<ArticleVersionIndex | null> {
    if (!isValidContentSlug(slug)) return null;
    const dir = await resolveArticleVersionsDir();
    try {
      const raw = await fs.readFile(path.join(dir, slug, 'index.json'), 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!isArticleVersionIndex(parsed)) {
        throw new ApiError('article-version-index-invalid', 500, '版本索引损坏');
      }
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async readBody(contentHash: string): Promise<string | null> {
    if (!isContentSha256(contentHash)) return null;
    const dir = await resolveArticleVersionsDir();
    // blob 共享目录按 hash 全局寻址——相同内容跨文章、跨版本也只存一份。
    try {
      return await fs.readFile(path.join(dir, 'blobs', `${contentHash}.md`), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private async writeBlobAndIndex(
    dir: string,
    slug: string,
    normalizedRawBody: string,
    contentHash: string,
    next: ArticleVersionIndex,
  ): Promise<void> {
    const blobsDir = path.join(dir, 'blobs');
    await fs.mkdir(blobsDir, { recursive: true });
    const blobPath = path.join(blobsDir, `${contentHash}.md`);
    try {
      const handle = await fs.open(blobPath, 'wx', 0o644);
      try {
        await handle.writeFile(normalizedRawBody, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existingBody = normalizeLf(await fs.readFile(blobPath, 'utf8'));
      if (sha256Hex(existingBody) !== contentHash) {
        throw new ApiError('article-version-hash-collision', 500, '内容哈希碰撞');
      }
    }
    await this.writeValidatedIndex(dir, slug, next);
  }

  private async writeValidatedIndex(dir: string, slug: string, next: ArticleVersionIndex): Promise<void> {
    const problems = verifyArticleVersionIndex(next);
    if (problems.length > 0) {
      throw new ApiError('article-version-index-invalid', 500, problems.join('；'));
    }
    const slugDir = path.join(dir, slug);
    await fs.mkdir(slugDir, { recursive: true });
    await atomicWriteFile(path.join(slugDir, 'index.json'), JSON.stringify(next, null, 2));
  }

  async appendVersion(input: {
    slug: string;
    rawBody: string;
    note: string;
    publishedAt: string;
    releaseId: string;
  }): Promise<{ index: ArticleVersionIndex; created: boolean }> {
    const slug = input.slug.trim();
    if (!isValidContentSlug(slug)) throw new ApiError('invalid-slug', 400, 'slug 须为小写 ascii 短横线');
    const normalizedRawBody = normalizeLf(input.rawBody);
    const dir = await resolveArticleVersionsDir();
    return withVersionLock(path.join(path.resolve(dir), slug), async () => {
      const existing = await this.readIndex(slug) ?? { slug, versions: [] };
      const contentHash = sha256Hex(normalizedRawBody);
      const next = appendArticleVersion(existing, {
        contentHash,
        note: input.note,
        publishedAt: input.publishedAt,
        releaseId: input.releaseId,
      });
      if (!next) return { index: existing, created: false };
      await this.writeBlobAndIndex(dir, slug, normalizedRawBody, contentHash, next);
      return { index: next, created: true };
    });
  }

  async syncLatestVersion(input: {
    slug: string;
    rawBody: string;
    publishedAt: string;
    releaseId: string;
  }): Promise<{ index: ArticleVersionIndex; updated: boolean }> {
    const slug = input.slug.trim();
    if (!isValidContentSlug(slug)) throw new ApiError('invalid-slug', 400, 'slug 须为小写 ascii 短横线');
    const normalizedRawBody = normalizeLf(input.rawBody);
    const dir = await resolveArticleVersionsDir();
    return withVersionLock(path.join(path.resolve(dir), slug), async () => {
      const existing = await this.readIndex(slug) ?? { slug, versions: [] };
      const contentHash = sha256Hex(normalizedRawBody);
      const next = upsertCurrentArticleVersion(existing, {
        contentHash,
        publishedAt: input.publishedAt,
        releaseId: input.releaseId,
      });
      if (!next) return { index: existing, updated: false };
      await this.writeBlobAndIndex(dir, slug, normalizedRawBody, contentHash, next);
      return { index: next, updated: true };
    });
  }

  async removeVersionTag(slugRaw: string, version: number): Promise<ArticleVersionIndex> {
    const slug = slugRaw.trim();
    if (!isValidContentSlug(slug)) throw new ApiError('invalid-slug', 400, 'slug 须为小写 ascii 短横线');
    const dir = await resolveArticleVersionsDir();
    return withVersionLock(path.join(path.resolve(dir), slug), async () => {
      const existing = await this.readIndex(slug);
      if (!existing) throw new ApiError('article-version-not-found', 404, '找不到该版本');
      let next: ArticleVersionIndex;
      try {
        next = removeArticleVersionTag(existing, version);
      } catch (err) {
        const code = err instanceof Error ? err.message : '';
        if (code === 'article-version-not-found') throw new ApiError(code, 404, '找不到该版本');
        if (code === 'cannot-remove-only-version') throw new ApiError(code, 400, '至少需保留一个基础版本');
        throw err;
      }
      await this.writeValidatedIndex(dir, slug, next);
      return next;
    });
  }

  async listSlugs(): Promise<string[]> {
    const dir = await resolveArticleVersionsDir();
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const out: string[] = [];
    for (const name of names) {
      if (!isValidContentSlug(name)) continue;
      if (name === 'blobs') continue; // 保留目录：共享内容寻址 blob 库，不是文章
      try {
        const stat = await fs.stat(path.join(dir, name));
        if (stat.isDirectory()) out.push(name);
      } catch { /* skip */ }
    }
    return out.sort();
  }
}
