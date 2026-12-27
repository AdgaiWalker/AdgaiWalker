/**
 * 公开内容秒级生效推送器（R2 Live Content Publisher）。
 * 原则：
 * 1) 严格只从已提交的 Git commit 树构建公开快照，绝不读取未提交的工作区草稿；
 * 2) 严格遵循 visibility === 'public' 与 deny.json（deny.json 损坏返回 'deny-all' 时 fail-closed 拒绝推送）；
 * 3) 按内容哈希跳过未变化的 bodies / i18n 大包，先并发上传变更数据，最后写入 ~280B 的 live/meta.json 原子指针；
 * 4) R2 不可用或未配置时 fail-open 静默跳过/告警，绝不阻塞或回滚 Git 主通道发布与删除。
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import matter from 'gray-matter';
import {
  comparePostsByActivityDesc,
  extractSummaryFromRaw,
  isArticleVersionIndex,
  LIVE_CONTENT_BODIES_SCHEMA,
  LIVE_CONTENT_INDEX_SCHEMA,
  LIVE_CONTENT_KEYS,
  LIVE_CONTENT_META_SCHEMA,
  LIVE_TRANSLATIONS_SCHEMA,
  projectPublicContentItem,
  toLiveIndexItem,
  type GeneratedContentItem,
  type LiveContentBodiesPayload,
  type LiveContentIndexPayload,
  type LiveContentMetaPayload,
  type LiveTranslationsPayload,
  type ProjectedArticleVersion,
} from '@walker/shared/content';
import {
  extractTranslationMeta,
  SECONDARY_LOCALES,
  type GeneratedTranslationItem,
  type SecondaryLocale,
} from '@walker/shared/i18n';
import { normalizeLegacyBody } from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import { resolveContentRepoRoot } from './content-log-dir';
import { FsMediaStorageConfig } from './fs-media-storage-config';
import { FsPublicSnapshotRepository } from './fs-public-snapshot.repository';
import { gitExec, gitSpawnBuf } from './git-plumbing-core';
import { createSignedPutObjectRequest, type S3ConnectionConfig } from './s3-sigv4';

const LIVE_CACHE_CONTROL = 'no-store, no-cache, must-revalidate, max-age=0';
const LIVE_JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const UPLOAD_TIMEOUT_MS = 12_000;

export interface LiveContentSnapshotBundle {
  revision: string;
  commitAt: string;
  generatedAt: string;
  recentCommits: string[];
  meta: LiveContentMetaPayload;
  index: LiveContentIndexPayload;
  bodies: LiveContentBodiesPayload;
  translations: Record<SecondaryLocale, LiveTranslationsPayload>;
}

export interface LiveContentPublishResult {
  ok: boolean;
  skipped?: boolean;
  revision?: string;
  itemCount?: number;
  uploadedKeys?: string[];
  skippedKeys?: string[];
  durationMs?: number;
  error?: string;
}

/** 单进程批量读取指定 Git commit 下多份文件内容，按字节长度严格切分（兼容中文 UTF-8 与空文件）。 */
export async function batchReadGitBlobs(
  repoRoot: string,
  commitSha: string,
  relPaths: readonly string[],
): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  if (relPaths.length === 0) return result;
  const stdin = Buffer.from(relPaths.map((rel) => `${commitSha}:${rel}\n`).join(''), 'utf8');
  const stdout = await gitSpawnBuf(repoRoot, ['cat-file', '--batch'], stdin, 20_000);

  let offset = 0;
  for (const rel of relPaths) {
    if (offset >= stdout.length) break;
    const nl = stdout.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = stdout.subarray(offset, nl).toString('utf8');
    offset = nl + 1;
    if (header.endsWith(' missing')) continue;
    const parts = header.split(' ');
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || size < 0 || offset + size > stdout.length) break;
    result.set(rel, stdout.subarray(offset, offset + size));
    offset += size + 1;
  }
  return result;
}

/** 从已提交的 Git commit 树构建与 generate-content 1:1 等价的公开内容快照包。 */
export async function buildLiveSnapshotFromCommit(options: {
  repoRoot: string;
  commitSha: string;
  deniedSlugs?: ReadonlySet<string>;
  now?: Date;
}): Promise<LiveContentSnapshotBundle> {
  const { repoRoot, commitSha } = options;
  const deniedSlugs = options.deniedSlugs ?? new Set<string>();
  const generatedAt = (options.now ?? new Date()).toISOString();

  const [commitAtRaw, recentRaw, treeRaw] = await Promise.all([
    gitExec(repoRoot, ['show', '-s', '--format=%cI', commitSha]),
    gitExec(repoRoot, ['rev-list', '-n', '8', commitSha]),
    gitExec(repoRoot, ['ls-tree', '-r', '--name-only', '-z', commitSha, '--', 'content/log', 'content/versions']),
  ]);
  const commitAt = commitAtRaw.trim() || generatedAt;
  const recentCommits = recentRaw
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const allPaths = treeRaw.split('\0').filter(Boolean);

  const primaryPaths: string[] = [];
  const translationPaths = new Map<SecondaryLocale, Array<{ slug: string; relPath: string }>>();
  for (const locale of SECONDARY_LOCALES) translationPaths.set(locale, []);
  const versionIndexPaths: Array<{ slug: string; relPath: string }> = [];

  for (const relPath of allPaths) {
    if (/^content\/log\/[^/]+\.(md|mdx)$/i.test(relPath)) {
      primaryPaths.push(relPath);
      continue;
    }
    const trMatch = relPath.match(/^content\/log\/([^/]+)\/([^/]+)\.(md|mdx)$/i);
    if (trMatch) {
      const bucket = translationPaths.get(trMatch[1] as SecondaryLocale);
      if (bucket) bucket.push({ slug: trMatch[2]!, relPath });
      continue;
    }
    const verMatch = relPath.match(/^content\/versions\/([^/]+)\/index\.json$/);
    if (verMatch) versionIndexPaths.push({ slug: verMatch[1]!, relPath });
  }

  const blobs = await batchReadGitBlobs(repoRoot, commitSha, [
    ...primaryPaths,
    ...Array.from(translationPaths.values()).flatMap((list) => list.map((x) => x.relPath)),
    ...versionIndexPaths.map((x) => x.relPath),
  ]);

  const versionsBySlug = new Map<string, ProjectedArticleVersion[]>();
  for (const { slug, relPath } of versionIndexPaths) {
    const buf = blobs.get(relPath);
    if (!buf) continue;
    try {
      const parsed = JSON.parse(buf.toString('utf8')) as unknown;
      if (!isArticleVersionIndex(parsed)) continue;
      versionsBySlug.set(
        slug,
        parsed.versions.map((v) => ({
          version: v.version,
          contentHash: v.contentHash,
          note: v.note,
          publishedAt: v.publishedAt,
          title: slug,
          updated: '',
          body: '',
        })),
      );
    } catch {
      // 忽略单个损坏索引，不中断公开主文构建
    }
  }

  const docs: GeneratedContentItem[] = [];
  for (const relPath of primaryPaths) {
    const slug = relPath.slice('content/log/'.length).replace(/\.(md|mdx)$/i, '');
    if (deniedSlugs.has(slug)) continue;
    const buf = blobs.get(relPath);
    if (!buf) continue;
    const raw = buf.toString('utf8');
    try {
      const m = matter(raw);
      const item = projectPublicContentItem({
        slug,
        raw,
        data: (m.data ?? {}) as Record<string, unknown>,
        content: m.content,
        versions: versionsBySlug.get(slug),
      });
      if (item) docs.push(item);
    } catch {
      continue;
    }
  }
  docs.sort(comparePostsByActivityDesc);

  const indexItems = docs.map(toLiveIndexItem);
  const bodies: Record<string, string> = {};
  const publicSlugSet = new Set<string>();
  for (const doc of docs) {
    bodies[doc.slug] = doc.body;
    publicSlugSet.add(doc.slug);
  }

  const translations = {} as Record<SecondaryLocale, LiveTranslationsPayload>;
  const translationsHashes: Partial<Record<SecondaryLocale, string>> = {};
  for (const locale of SECONDARY_LOCALES) {
    const items: GeneratedTranslationItem[] = [];
    for (const { slug, relPath } of translationPaths.get(locale) ?? []) {
      if (!publicSlugSet.has(slug)) continue;
      const buf = blobs.get(relPath);
      if (!buf) continue;
      const raw = buf.toString('utf8');
      try {
        const m = matter(raw);
        const meta = extractTranslationMeta((m.data ?? {}) as Record<string, unknown>, slug);
        items.push({
          slug,
          locale,
          title: meta.title,
          summary: meta.summary || extractSummaryFromRaw(raw),
          body: normalizeLegacyBody(m.content),
          updated: meta.updated,
          sourceHash: meta.sourceHash,
        });
      } catch {
        continue;
      }
    }
    items.sort((a, b) => a.slug.localeCompare(b.slug));
    translations[locale] = {
      schema: LIVE_TRANSLATIONS_SCHEMA,
      locale,
      revision: commitSha,
      commitAt,
      generatedAt,
      items,
    };
    translationsHashes[locale] = sha256Hex(JSON.stringify(items)).slice(0, 16);
  }

  const indexHash = sha256Hex(JSON.stringify(indexItems)).slice(0, 16);
  const bodiesHash = sha256Hex(JSON.stringify(bodies)).slice(0, 16);

  return {
    revision: commitSha,
    commitAt,
    generatedAt,
    recentCommits,
    meta: {
      schema: LIVE_CONTENT_META_SCHEMA,
      revision: commitSha,
      commitAt,
      generatedAt,
      recentCommits,
      indexHash,
      bodiesHash,
      translationsHashes,
    },
    index: {
      schema: LIVE_CONTENT_INDEX_SCHEMA,
      revision: commitSha,
      commitAt,
      generatedAt,
      items: indexItems,
    },
    bodies: {
      schema: LIVE_CONTENT_BODIES_SCHEMA,
      revision: commitSha,
      commitAt,
      generatedAt,
      bodies,
    },
    translations,
  };
}

@Injectable()
export class R2LiveContentPublisher {
  private readonly logger = new Logger(R2LiveContentPublisher.name);
  /** 进程内内容哈希跳过缓存：bodies 或 en 译文未变更时跳过冗余 PUT。 */
  private readonly lastUploadedHashByKey = new Map<string, string>();
  private lastBucketScope = '';

  constructor(
    @Optional()
    @Inject(FsMediaStorageConfig)
    private readonly storageConfig?: FsMediaStorageConfig,
    @Optional()
    @Inject(FsPublicSnapshotRepository)
    private readonly snapshots?: FsPublicSnapshotRepository,
  ) {}

  private async putJsonObject(config: S3ConnectionConfig, key: string, payload: unknown): Promise<void> {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const signed = await createSignedPutObjectRequest(config, {
      key,
      body,
      contentType: LIVE_JSON_CONTENT_TYPE,
      cacheControl: LIVE_CACHE_CONTROL,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(signed.url, {
        method: 'PUT',
        headers: signed.headers,
        body: new Uint8Array(body),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`R2 PUT ${key} failed (${res.status})`);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 将刚推上 GitHub 的 commit 秒级同步至 Cloudflare R2：
   * 先并发上传有变更的数据文件，最后写入 ~280B live/meta.json 原子指针。
   */
  async publishFromCommit(
    commitSha: string | null | undefined,
    repoRootOverride?: string,
  ): Promise<LiveContentPublishResult> {
    if (!commitSha?.trim()) return { ok: false, skipped: true, error: 'missing-commit' };
    if (!this.storageConfig) return { ok: false, skipped: true, error: 'storage-config-unavailable' };
    const stored = this.storageConfig.read();
    if (!stored?.endpoint || !stored.bucket || !stored.accessKeyId || !stored.secretAccessKey) {
      return { ok: false, skipped: true, error: 'r2-not-configured' };
    }
    const repoRoot = repoRootOverride || resolveContentRepoRoot();
    if (!repoRoot) return { ok: false, skipped: true, error: 'repo-root-not-found' };

    const t0 = Date.now();
    try {
      const denyState = this.snapshots ? await this.snapshots.readDeniedSlugs() : new Set<string>();
      if (denyState === 'deny-all') throw new Error('public-deny-list-corrupt');

      const bundle = await buildLiveSnapshotFromCommit({
        repoRoot,
        commitSha: commitSha.trim(),
        deniedSlugs: denyState,
      });

      const s3Config: S3ConnectionConfig = {
        endpoint: stored.endpoint,
        region: stored.region || 'auto',
        bucket: stored.bucket,
        accessKeyId: stored.accessKeyId,
        secretAccessKey: stored.secretAccessKey,
      };
      const bucketScope = `${stored.endpoint}|${stored.bucket}`;
      if (this.lastBucketScope !== bucketScope) {
        this.lastUploadedHashByKey.clear();
        this.lastBucketScope = bucketScope;
      }

      const candidates: Array<{ key: string; hash: string; payload: unknown }> = [
        { key: LIVE_CONTENT_KEYS.index, hash: bundle.meta.indexHash, payload: bundle.index },
        { key: LIVE_CONTENT_KEYS.bodies, hash: bundle.meta.bodiesHash, payload: bundle.bodies },
        ...SECONDARY_LOCALES.map((locale) => ({
          key: LIVE_CONTENT_KEYS.translations(locale),
          hash: bundle.meta.translationsHashes[locale] ?? '',
          payload: bundle.translations[locale],
        })),
      ];

      const uploadedKeys: string[] = [];
      const skippedKeys: string[] = [];
      const dataUploads: Promise<void>[] = [];

      for (const item of candidates) {
        if (item.hash && this.lastUploadedHashByKey.get(item.key) === item.hash) {
          skippedKeys.push(item.key);
          continue;
        }
        dataUploads.push(
          this.putJsonObject(s3Config, item.key, item.payload).then(() => {
            if (item.hash) this.lastUploadedHashByKey.set(item.key, item.hash);
            uploadedKeys.push(item.key);
          }),
        );
      }

      await Promise.all(dataUploads);
      await this.putJsonObject(s3Config, LIVE_CONTENT_KEYS.meta, bundle.meta);
      uploadedKeys.push(LIVE_CONTENT_KEYS.meta);

      const durationMs = Date.now() - t0;
      this.logger.log(
        `R2 实时内容已更新: ${commitSha.slice(0, 7)} (${bundle.index.items.length} 篇, 上传 ${uploadedKeys.length} / 跳过 ${skippedKeys.length}, ${durationMs}ms)`,
      );
      return {
        ok: true,
        revision: commitSha.trim(),
        itemCount: bundle.index.items.length,
        uploadedKeys,
        skippedKeys,
        durationMs,
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`R2 实时内容推送失败（不影响 Git 主发布）: ${msg}`);
      return { ok: false, error: msg, durationMs: Date.now() - t0 };
    }
  }
}
