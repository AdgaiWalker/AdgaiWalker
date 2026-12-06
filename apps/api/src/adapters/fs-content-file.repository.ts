/**
 * 文件系统内容仓储 — 读写 monorepo content/log（含台账所需的 frontmatter 解析读取）
 */
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import matter from 'gray-matter';
import { isContentSha256, isValidContentSlug, normalizeLf } from '@walker/shared';
import { sha256Hex } from '../common/crypto';
import { atomicWriteFile, createKeyedLock } from '../common/fs-atomic';
import { ApiError, validationError } from '../common/http-error';
import { resolveContentLogDir } from './content-log-dir';

export type ContentFileMeta = {
  slug: string;
  title: string;
  type: string;
  updatedAt: string;
};

export type ContentFileDetail = ContentFileMeta & {
  raw: string;
  hash: string;
  ext: '.md' | '.mdx';
};

export type ContentDocument = ContentFileDetail & {
  frontmatter: Record<string, unknown>;
  body: string;
};

export interface ContentLedgerSourceEntry {
  slug: string;
  title: string;
  /** frontmatter.type 原值（knowledge/learn/idea/tool/project） */
  type: string;
  /** 正文归一化后的 SHA-256，供台账侧缓存 publicHash 复用 */
  hash?: string;
  /** 原始 frontmatter：门禁判空与可见性解析共用同一份数据 */
  frontmatter: Record<string, unknown>;
  /** 现有文件读取已获得正文；供公开投影 hash 计算复用。 */
  body?: string;
  updatedAt: string;
}

const withContentLock = createKeyedLock();

type ContentTargetFile = { full: string; ext: '.md' | '.mdx'; mode: number };

async function existingTarget(dir: string, slug: string): Promise<ContentTargetFile | null> {
  const found: ContentTargetFile[] = [];
  for (const ext of ['.md', '.mdx'] as const) {
    const full = path.join(dir, `${slug}${ext}`);
    try {
      const stat = await fs.lstat(full);
      if (!stat.isFile()) throw new ApiError('content-file-invalid', 409, '内容目标不是普通文件');
      found.push({ full, ext, mode: stat.mode & 0o777 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (found.length > 1) throw new ApiError('content-file-ambiguous', 409, '同一内容 slug 同时存在 md 与 mdx 文件');
  return found[0] ?? null;
}

export function parseFrontmatterSafe(raw: string): { data: Record<string, unknown>; content: string } {
  try {
    const parsed = matter(raw);
    const data =
      parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
        ? (parsed.data as Record<string, unknown>)
        : {};
    return { data, content: typeof parsed.content === 'string' ? parsed.content : '' };
  } catch {
    return { data: {}, content: '' };
  }
}

function buildDocument(slug: string, raw: string, hash: string, ext: '.md' | '.mdx', mtime: Date): ContentDocument {
  const { data, content } = parseFrontmatterSafe(raw);
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : slug;
  const type = typeof data.type === 'string' && data.type.trim() ? data.type.trim() : 'knowledge';
  return {
    slug,
    title,
    type,
    updatedAt: mtime.toISOString(),
    raw,
    hash,
    ext,
    frontmatter: data,
    body: content,
  };
}

function toFileDetail(doc: ContentDocument): ContentFileDetail {
  const { frontmatter: _fm, body: _body, ...fileDetail } = doc;
  return fileDetail;
}

function toLedgerSource(doc: ContentDocument): ContentLedgerSourceEntry {
  return {
    slug: doc.slug,
    title: doc.title,
    type: doc.type,
    hash: doc.hash,
    frontmatter: doc.frontmatter,
    body: doc.body,
    updatedAt: doc.updatedAt,
  };
}

type CachedDocumentEntry = {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  doc: ContentDocument;
};

function statMatchesCache(entry: CachedDocumentEntry, st: Stats): boolean {
  return (
    entry.mtimeMs === st.mtimeMs &&
    entry.ctimeMs === st.ctimeMs &&
    entry.size === st.size &&
    entry.ino === st.ino
  );
}

function cloneDocument(doc: ContentDocument): ContentDocument {
  return {
    ...doc,
    frontmatter: { ...doc.frontmatter },
  };
}

@Injectable()
export class FsContentFileRepository {
  private readonly docCache = new Map<string, CachedDocumentEntry>();

  private evictSlug(dir: string, slug: string): void {
    this.docCache.delete(path.resolve(dir, `${slug}.md`));
    this.docCache.delete(path.resolve(dir, `${slug}.mdx`));
  }

  private async readOrReuseDocument(
    fullPath: string,
    slug: string,
    ext: '.md' | '.mdx',
    st: Stats,
  ): Promise<ContentDocument> {
    const resolved = path.resolve(fullPath);
    const cached = this.docCache.get(resolved);
    if (cached && statMatchesCache(cached, st)) {
      return cloneDocument(cached.doc);
    }
    const raw = normalizeLf(await fs.readFile(resolved, 'utf8'));
    const doc = buildDocument(slug, raw, sha256Hex(raw), ext, st.mtime);
    this.docCache.set(resolved, {
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      ino: st.ino,
      doc,
    });
    return cloneDocument(doc);
  }

  private async readAllDocuments(): Promise<ContentDocument[]> {
    const dir = path.resolve(await resolveContentLogDir());
    const names = await fs.readdir(dir);
    const candidateNames = names.filter((name) => /\.(md|mdx)$/i.test(name));
    const seenPaths = new Set<string>();
    const results = await Promise.all(
      candidateNames.map(async (name): Promise<ContentDocument | null> => {
        const fullPath = path.resolve(dir, name);
        let st: Stats;
        try {
          st = await fs.stat(fullPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
        if (!st.isFile()) return null;
        seenPaths.add(fullPath);
        const ext = name.toLowerCase().endsWith('.mdx') ? '.mdx' : '.md';
        const slug = name.replace(/\.(md|mdx)$/i, '');
        try {
          return await this.readOrReuseDocument(fullPath, slug, ext, st);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            seenPaths.delete(fullPath);
            return null;
          }
          throw error;
        }
      }),
    );
    for (const key of this.docCache.keys()) {
      if (!seenPaths.has(key)) {
        this.docCache.delete(key);
      }
    }
    return results.filter((doc): doc is ContentDocument => doc !== null);
  }

  async listDocuments(): Promise<ContentDocument[]> {
    const docs = await this.readAllDocuments();
    return docs.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async getDocument(slug: string): Promise<ContentDocument | null> {
    if (!isValidContentSlug(slug)) return null;
    const dir = path.resolve(await resolveContentLogDir());
    const target = await existingTarget(dir, slug);
    if (!target) {
      this.evictSlug(dir, slug);
      return null;
    }
    const fullPath = path.resolve(target.full);
    const stat = await fs.stat(fullPath);
    return this.readOrReuseDocument(fullPath, slug, target.ext, stat);
  }

  async list(): Promise<ContentFileMeta[]> {
    const docs = await this.listDocuments();
    return docs.map(({ slug, title, type, updatedAt }) => ({ slug, title, type, updatedAt }));
  }

  async get(slug: string): Promise<ContentFileDetail | null> {
    const doc = await this.getDocument(slug);
    return doc ? toFileDetail(doc) : null;
  }

  /** expectedHash is null only for create-if-absent; otherwise it must match current UTF-8 bytes. */
  async save(slug: string, raw: string, expectedHash: string | null): Promise<ContentFileDetail> {
    if (!isValidContentSlug(slug)) throw new ApiError('invalid-slug', 400, 'slug 须为小写 ascii 短横线');
    const normalized = normalizeLf(raw);
    if (!normalized.trimStart().startsWith('---')) throw new ApiError('invalid-frontmatter', 400, '正文须以 YAML frontmatter --- 开头');
    if (expectedHash !== null && !isContentSha256(expectedHash)) throw validationError('expectedHash 必须是正文 SHA-256 或 null');
    const dir = path.resolve(await resolveContentLogDir());
    const lockKey = path.join(dir, slug);
    return withContentLock(lockKey, async () => {
      const existing = await existingTarget(dir, slug);
      const previousText = existing ? normalizeLf(await fs.readFile(existing.full, 'utf8')) : null;
      const currentHash = previousText !== null ? sha256Hex(previousText) : null;
      if (currentHash !== expectedHash) {
        throw new ApiError('content-version-conflict', 409, '内容已变化，请重新读取后再保存');
      }
      const ext = existing?.ext ?? '.md';
      const full = path.resolve(existing?.full ?? path.join(dir, `${slug}${ext}`));
      await atomicWriteFile(full, normalized, { mode: existing?.mode ?? 0o644 });
      const stat = await fs.stat(full);
      const doc = buildDocument(slug, normalized, sha256Hex(normalized), ext, stat.mtime);
      this.docCache.set(full, {
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        size: stat.size,
        ino: stat.ino,
        doc,
      });
      return toFileDetail(cloneDocument(doc));
    });
  }

  async delete(slug: string): Promise<boolean> {
    if (!isValidContentSlug(slug)) return false;
    const dir = path.resolve(await resolveContentLogDir());
    const lockKey = path.join(dir, slug);
    return withContentLock(lockKey, async () => {
      const existing = await existingTarget(dir, slug);
      if (!existing) {
        this.evictSlug(dir, slug);
        return false;
      }
      const full = path.resolve(existing.full);
      await fs.unlink(full);
      this.docCache.delete(full);
      return true;
    });
  }

  async listLedger(): Promise<ContentLedgerSourceEntry[]> {
    const docs = await this.readAllDocuments();
    return docs
      .map(toLedgerSource)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.slug.localeCompare(b.slug));
  }

  async getLedger(slug: string): Promise<ContentLedgerSourceEntry | null> {
    const doc = await this.getDocument(slug);
    return doc ? toLedgerSource(doc) : null;
  }
}
