/**
 * 公开内容秒级生效推送器（R2 Live Content Publisher）。
 * 原则：
 * 1) 严格只从已提交的 Git commit 树（如 origin/main）构建公开快照，绝不读取未提交的工作区草稿；
 * 2) 严格遵循 visibility === 'public' 与 deny.json（deny.json 损坏时 fail-closed 拒绝推送）；
 * 3) 先并行上传 bodies / i18n / manifest，再上传 content-index.json，确保前台原子切换无缺正文窗口；
 * 4) R2 不可用或未配置时 fail-open 静默跳过/告警，绝不阻塞或回滚 Git 主通道发布与删除。
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import matter from 'gray-matter';
import {
  comparePostsByActivityDesc,
  extractSummaryFromRaw,
  extractTranslationMeta,
  isArticleVersionIndex,
  LIVE_CONTENT_BODIES_SCHEMA,
  LIVE_CONTENT_INDEX_SCHEMA,
  LIVE_CONTENT_KEYS,
  LIVE_TRANSLATIONS_SCHEMA,
  normalizeLegacyBody,
  projectPublicContentItem,
  publicManifest,
  SECONDARY_LOCALES,
  toLiveIndexItem,
  type GeneratedContentItem,
  type GeneratedTranslationItem,
  type LiveContentBodiesPayload,
  type LiveContentIndexPayload,
  type LiveTranslationsPayload,
  type ProjectedArticleVersion,
  type SecondaryLocale,
} from '@walker/shared';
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
  index: LiveContentIndexPayload;
  bodies: LiveContentBodiesPayload;
  translations: Record<SecondaryLocale, LiveTranslationsPayload>;
  manifest: ReturnType<typeof publicManifest> & { gitCommit: string };
}

export interface LiveContentPublishResult {
  ok: boolean;
  skipped?: boolean;
  revision?: string;
  itemCount?: number;
  durationMs?: number;
  error?: string;
}

/** 单进程批量读取指定 Git commit 下多份文件内容，按字节长度严格切分（兼容中文 UTF-8）。 */
async function batchReadGitBlobs(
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
    offset += size + 1; // 跳过 git cat-file --batch 末尾换行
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

  const [commitAtRaw, treeRaw] = await Promise.all([
    gitExec(repoRoot, ['show', '-s', '--format=%cI', commitSha]),
    gitExec(repoRoot, ['ls-tree', '-r', '--name-only', '-z', commitSha, '--', 'content/log', 'content/versions']),
  ]);
  const commitAt = commitAtRaw.trim() || generatedAt;
  const allPaths = treeRaw.split('\0').filter(Boolean);

  const primaryPaths: string[] = [];
  const translationPaths = new Map<SecondaryLocale, Array<{ slug: string; relPath: string }>>();
  for (const locale of SECONDARY_LOCALES) translationPaths.set(locale, []);
  const versionIndexPaths: Array<{ slug: string; relPath: string }> = [];

  for (const relPath of allPaths) {
    const primaryMatch = relPath.match(/^content\/log\/([^/]+)\.(md|mdx)$/i);
    if (primaryMatch) {
      primaryPaths.push(relPath);
      continue;
    }
    const trMatch = relPath.match(/^content\/log\/([^/]+)\/([^/]+)\.(md|mdx)$/i);
    if (trMatch) {
      const locale = trMatch[1] as SecondaryLocale;
      const slug = trMatch[2]!;
      const bucket = translationPaths.get(locale);
      if (bucket) bucket.push({ slug, relPath });
      continue;
    }
    const verMatch = relPath.match(/^content\/versions\/([^/]+)\/index\.json$/);
    if (verMatch) {
      versionIndexPaths.push({ slug: verMatch[1]!, relPath });
    }
  }

  const pathsToRead = [
    ...primaryPaths,
    ...Array.from(translationPaths.values()).flatMap((list) => list.map((x) => x.relPath)),
    ...versionIndexPaths.map((x) => x.relPath),
  ];
  const blobs = await batchReadGitBlobs(repoRoot, commitSha, pathsToRead);

  // 1. 读取已提交版本索引，用于计算 versionCount 与 revisedAt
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

  // 2. 构建公开文章列表与正文表
  const docs: GeneratedContentItem[] = [];
  for (const relPath of primaryPaths) {
    const slug = relPath.slice('content/log/'.length).replace(/\.(md|mdx)$/i, '');
    if (deniedSlugs.has(slug)) continue;
    const buf = blobs.get(relPath);
    if (!buf) continue;
    const raw = buf.toString('utf8');
    let parsed: { data: Record<string, unknown>; content: string };
    try {
      const m = matter(raw);
      parsed = { data: (m.data ?? {}) as Record<string, unknown>, content: m.content };
    } catch {
      continue;
    }
    const item = projectPublicContentItem({
      slug,
      raw,
      data: parsed.data,
      content: parsed.content,
      versions: versionsBySlug.get(slug),
    });
    if (item) docs.push(item);
  }
  docs.sort(comparePostsByActivityDesc);

  const indexItems = docs.map(toLiveIndexItem);
  const bodies: Record<string, string> = {};
  const publicSlugSet = new Set<string>();
  for (const doc of docs) {
    bodies[doc.slug] = doc.body;
    publicSlugSet.add(doc.slug);
  }

  // 3. 构建多语言译文（Fail-Closed：仅纳入公开主文对应译文）
  const translations = {} as Record<SecondaryLocale, LiveTranslationsPayload>;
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
  }

  const rawManifest = publicManifest(docs, sha256Hex);
  return {
    revision: commitSha,
    commitAt,
    generatedAt,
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
    manifest: {
      ...rawManifest,
      gitCommit: commitSha,
    },
  };
}

@Injectable()
export class R2LiveContentPublisher {
  private readonly logger = new Logger(R2LiveContentPublisher.name);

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
    const signed = createSignedPutObjectRequest(config, {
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
      if (!res.ok) {
        throw new Error(`R2 PUT ${key} failed (${res.status})`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 将刚推上 GitHub 的 commit 秒级同步至 Cloudflare R2（live/content-*.json）。
   * 仅同步公开文章；未配置 R2 或网络失败时 fail-open 记录日志，不破坏主流程。
   */
  async publishFromCommit(commitSha: string | null | undefined, repoRootOverride?: string): Promise<LiveContentPublishResult> {
    if (!commitSha || !commitSha.trim()) {
      return { ok: false, skipped: true, error: 'missing-commit' };
    }
    if (!this.storageConfig) {
      return { ok: false, skipped: true, error: 'storage-config-unavailable' };
    }
    const stored = this.storageConfig.read();
    if (
      !stored ||
      !stored.endpoint ||
      !stored.bucket ||
      !stored.accessKeyId ||
      !stored.secretAccessKey
    ) {
      return { ok: false, skipped: true, error: 'r2-not-configured' };
    }
    const repoRoot = repoRootOverride || resolveContentRepoRoot();
    if (!repoRoot) {
      return { ok: false, skipped: true, error: 'repo-root-not-found' };
    }

    const t0 = Date.now();
    try {
      // Fail-closed：若 deny.json 损坏（返回 'deny-all'），拒绝向 R2 推送可能含禁访文章的快照
      const denyState = this.snapshots ? await this.snapshots.readDeniedSlugs() : new Set<string>();
      if (denyState === 'deny-all') {
        throw new Error('public-deny-list-corrupt');
      }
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

      // 先并行上传正文、多语言译文与 manifest，再上传 index，保证前台切到新 revision 时正文已就绪
      await Promise.all([
        this.putJsonObject(s3Config, LIVE_CONTENT_KEYS.bodies, bundle.bodies),
        this.putJsonObject(s3Config, LIVE_CONTENT_KEYS.manifest, bundle.manifest),
        ...SECONDARY_LOCALES.map((locale) =>
          this.putJsonObject(s3Config, LIVE_CONTENT_KEYS.translations(locale), bundle.translations[locale]),
        ),
      ]);
      await this.putJsonObject(s3Config, LIVE_CONTENT_KEYS.index, bundle.index);

      const durationMs = Date.now() - t0;
      this.logger.log(
        `R2 实时内容已更新: ${commitSha.slice(0, 7)} (${bundle.index.items.length} 篇, ${durationMs}ms)`,
      );
      return {
        ok: true,
        revision: commitSha.trim(),
        itemCount: bundle.index.items.length,
        durationMs,
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`R2 实时内容推送失败（不影响 Git 主发布）: ${msg}`);
      return { ok: false, error: msg, durationMs: Date.now() - t0 };
    }
  }
}
