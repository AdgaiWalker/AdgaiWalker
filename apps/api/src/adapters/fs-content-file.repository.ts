/**
 * 文件系统内容仓储 — 读写 monorepo content/log（含台账所需的 frontmatter 解析读取）
 */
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

export interface ContentLedgerSourceEntry {
  slug: string;
  title: string;
  /** frontmatter.type 原值（knowledge/learn/idea/tool/project） */
  type: string;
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

function fmField(raw: string, key: string): string | undefined {
  const re = new RegExp(`^${key}:\\s*(.+)$`, 'm');
  const m = raw.match(re);
  if (!m) return undefined;
  return m[1]!.trim().replace(/^["']|["']$/g, '');
}

function toLedgerEntry(fileName: string, raw: string, mtime: Date): ContentLedgerSourceEntry {
  const slug = fileName.replace(/\.(md|mdx)$/i, '');
  const parsed = matter(raw);
  const data = (parsed.data ?? {}) as Record<string, unknown>;
  const title = typeof data.title === 'string' && data.title.trim() ? data.title : slug;
  const type = typeof data.type === 'string' && data.type.trim() ? data.type : 'knowledge';
  return {
    slug,
    title,
    type,
    frontmatter: data,
    body: parsed.content,
    updatedAt: mtime.toISOString(),
  };
}

function detail(slug: string, raw: string, hash: string, ext: '.md' | '.mdx', mtime: Date): ContentFileDetail {
  return {
    slug,
    title: fmField(raw, 'title') ?? slug,
    type: fmField(raw, 'type') ?? 'knowledge',
    updatedAt: mtime.toISOString(),
    raw,
    hash,
    ext,
  };
}

@Injectable()
export class FsContentFileRepository {
  async list(): Promise<ContentFileMeta[]> {
    const dir = await resolveContentLogDir();
    const names = await fs.readdir(dir);
    const out: ContentFileMeta[] = [];
    for (const name of names) {
      if (!/\.(md|mdx)$/i.test(name)) continue;
      const full = path.join(dir, name);
      const st = await fs.stat(full);
      if (!st.isFile()) continue;
      const raw = await fs.readFile(full, 'utf8');
      const slug = name.replace(/\.(md|mdx)$/i, '');
      out.push({
        slug,
        title: fmField(raw, 'title') ?? slug,
        type: fmField(raw, 'type') ?? 'knowledge',
        updatedAt: st.mtime.toISOString(),
      });
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async get(slug: string): Promise<ContentFileDetail | null> {
    if (!isValidContentSlug(slug)) return null;
    const dir = await resolveContentLogDir();
    const target = await existingTarget(dir, slug);
    if (!target) return null;
    const raw = normalizeLf(await fs.readFile(target.full, 'utf8'));
    const stat = await fs.stat(target.full);
    return detail(slug, raw, sha256Hex(raw), target.ext, stat.mtime);
  }

  /** expectedHash is null only for create-if-absent; otherwise it must match current UTF-8 bytes. */
  async save(slug: string, raw: string, expectedHash: string | null): Promise<ContentFileDetail> {
    if (!isValidContentSlug(slug)) throw new ApiError('invalid-slug', 400, 'slug 须为小写 ascii 短横线');
    const normalized = normalizeLf(raw);
    if (!normalized.trimStart().startsWith('---')) throw new ApiError('invalid-frontmatter', 400, '正文须以 YAML frontmatter --- 开头');
    if (expectedHash !== null && !isContentSha256(expectedHash)) throw validationError('expectedHash 必须是正文 SHA-256 或 null');
    const dir = await resolveContentLogDir();
    const lockKey = path.join(path.resolve(dir), slug);
    return withContentLock(lockKey, async () => {
      const existing = await existingTarget(dir, slug);
      const previousText = existing ? normalizeLf(await fs.readFile(existing.full, 'utf8')) : null;
      const currentHash = previousText !== null ? sha256Hex(previousText) : null;
      if (currentHash !== expectedHash) {
        throw new ApiError('content-version-conflict', 409, '内容已变化，请重新读取后再保存');
      }
      const ext = existing?.ext ?? '.md';
      const full = existing?.full ?? path.join(dir, `${slug}${ext}`);
      await atomicWriteFile(full, normalized, { mode: existing?.mode ?? 0o644 });
      const stat = await fs.stat(full);
      return detail(slug, normalized, sha256Hex(normalized), ext, stat.mtime);
    });
  }

  async delete(slug: string): Promise<boolean> {
    if (!isValidContentSlug(slug)) return false;
    const dir = await resolveContentLogDir();
    const lockKey = path.join(path.resolve(dir), slug);
    return withContentLock(lockKey, async () => {
      const existing = await existingTarget(dir, slug);
      if (!existing) return false;
      await fs.unlink(existing.full);
      return true;
    });
  }

  async listLedger(): Promise<ContentLedgerSourceEntry[]> {
    const dir = await resolveContentLogDir();
    const names = await fs.readdir(dir);
    const out: ContentLedgerSourceEntry[] = [];
    for (const name of names) {
      if (!/\.(md|mdx)$/i.test(name)) continue;
      const full = path.join(dir, name);
      const st = await fs.stat(full);
      if (!st.isFile()) continue;
      const raw = await fs.readFile(full, 'utf8');
      out.push(toLedgerEntry(name, raw, st.mtime));
    }
    return out.sort(
      (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.slug.localeCompare(b.slug),
    );
  }

  async getLedger(slug: string): Promise<ContentLedgerSourceEntry | null> {
    if (!isValidContentSlug(slug)) return null;
    const dir = await resolveContentLogDir();
    const target = await existingTarget(dir, slug);
    if (!target) return null;
    const raw = await fs.readFile(target.full, 'utf8');
    const st = await fs.stat(target.full);
    return toLedgerEntry(`${slug}${target.ext}`, raw, st.mtime);
  }
}
