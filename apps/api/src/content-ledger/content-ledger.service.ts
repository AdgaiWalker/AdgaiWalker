/**
 * 内容台账读模型（PRD A1/A2、TECH-DESIGN §6.1）
 *
 * 阶段与分组**只**来自 packages/shared 的唯一实现：
 *   resolveVisibility（可见性）· missingPublishedPostFields（门禁缺口）·
 *   deriveContentStage（四阶段）· resolveContentGroup（展示分组）
 * 本层不做任何判据推导，只做「文件事实 + git 事实」的合流。
 *
 * git 不可用时如实置 gitAvailable=false（阶段相关的脏/干净事实缺失），
 * 由前端显示「未知」，不得据此编造「已上线」（PRD §3.8）。
 */
import {
  Inject,
  Injectable,
  Optional } from '@nestjs/common';
import {
  missingPublishedPostFields,
  parseSeriesOrder,
  resolveVisibility,
} from '@walker/shared/content';
import {
  computePublicItemHashSafe,
  deriveContentStage,
  resolveContentGroup,
  type ContentLedger,
  type ContentLedgerEntry,
} from '@walker/shared/ops';
import { sha256Hex } from '../common/crypto';
import {
  FsContentFileRepository,
  type ContentLedgerSourceEntry,
  } from '../adapters/fs-content-file.repository';
import { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';

const MAX_PUBLIC_HASH_CACHE = 512;

@Injectable()
export class ContentLedgerService {
  private readonly publicHashCache = new Map<string, string>();

  constructor(
    @Inject(FsContentFileRepository)
    private readonly files: FsContentFileRepository,
    @Inject(NodeGitStatusRepository) private readonly git: NodeGitStatusRepository,
    @Optional() @Inject(PrismaContentReleaseRepository)
    private readonly releases?: PrismaContentReleaseRepository,
    @Optional() @Inject(FsPublicSnapshotRepository)
    private readonly snapshots?: FsPublicSnapshotRepository,
  ) {}

  async ledger(): Promise<ContentLedger> {
    const [entries, git] = await Promise.all([
      this.files.listLedger(),
      this.git.snapshot(),
    ]);
    const sourceHashBySlug = new Map<string, string>();
    for (const entry of entries) {
      if (entry.hash) sourceHashBySlug.set(entry.slug, entry.hash);
    }
    const translationsBySlug =
      typeof this.files.listTranslationStatusesBySlug === 'function'
        ? await this.files.listTranslationStatusesBySlug(sourceHashBySlug).catch(() => new Map())
        : new Map();
    let publicationAvailable = Boolean(this.releases);
    let latestAttemptBySlug = new Map<string, string>();
    let latestPublishedBySlug = new Map<string, { verifiedHash: string | null; verifiedAt: string | null }>();
    if (this.releases) {
      if (typeof this.releases.listLedgerPublicationStats === 'function') {
        try {
          const stats = await this.releases.listLedgerPublicationStats();
          latestAttemptBySlug = stats.latestAttemptBySlug;
          latestPublishedBySlug = stats.latestPublishedBySlug;
        } catch {
          publicationAvailable = false;
        }
      } else {
        const releasesResult = await Promise.allSettled([
          this.releases.listLatestPerTarget(),
          this.releases.listLatestPublishedPerTarget(),
        ]);
        publicationAvailable = releasesResult.every((result) => result.status === 'fulfilled');
        if (releasesResult[0].status === 'fulfilled') {
          latestAttemptBySlug = new Map(releasesResult[0].value.map((release) => [release.target.slug, release.stage]));
        }
        if (releasesResult[1].status === 'fulfilled') {
          latestPublishedBySlug = new Map(
            releasesResult[1].value.map((release) => [
              release.target.slug,
              { verifiedHash: release.verifiedHash, verifiedAt: release.verifiedAt },
            ]),
          );
        }
      }
    }
    let indexedBySlug = new Map<string, string>();
    if (this.snapshots) {
      try {
        indexedBySlug = new Map((await this.snapshots.readActive()).items.map((item) => [item.slug, item.hash]));
      } catch {
        // 快照不可读时索引版本未知，不把缺失伪装成已同步。
      }
    }
    const dirtyFiles = new Set(git.dirtyFiles);
    return {
      items: entries.map((entry) => {
        const item = this.toItem(entry, dirtyFiles, git.available);
        const translations = translationsBySlug.get(entry.slug);
        if (translations && Object.keys(translations).length > 0) {
          item.translations = translations;
        }
        const published = latestPublishedBySlug.get(entry.slug);
        item.publication = {
          currentPublicHash: this.currentPublicHash(entry),
          publishedHash: published?.verifiedHash ?? null,
          verifiedAt: published?.verifiedAt ?? null,
          indexedHash: indexedBySlug.get(entry.slug) ?? null,
          latestAttemptStage: (latestAttemptBySlug.get(entry.slug) ?? null) as NonNullable<ContentLedger['items'][number]['publication']>['latestAttemptStage'],
        };
        return item;
      }),
      generatedAt: new Date().toISOString(),
      gitAvailable: git.available,
      publicationAvailable,
    };
  }

  private currentPublicHash(entry: ContentLedgerSourceEntry): string | null {
    if (entry.body === undefined) return null;
    if (!entry.hash) {
      return computePublicItemHashSafe(entry.slug, entry.frontmatter, entry.body, sha256Hex);
    }
    const cacheKey = `${entry.slug}:${entry.hash}`;
    const cached = this.publicHashCache.get(cacheKey);
    if (cached !== undefined) {
      this.publicHashCache.delete(cacheKey);
      this.publicHashCache.set(cacheKey, cached);
      return cached;
    }
    const computed = computePublicItemHashSafe(entry.slug, entry.frontmatter, entry.body, sha256Hex);
    if (computed === null) return null;
    if (this.publicHashCache.size >= MAX_PUBLIC_HASH_CACHE) {
      const oldestKey = this.publicHashCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.publicHashCache.delete(oldestKey);
      }
    }
    this.publicHashCache.set(cacheKey, computed);
    return computed;
  }

  /** 单条：文件事实 + git 事实 → shared 判据 */
  private toItem(
    entry: ContentLedgerSourceEntry,
    dirtyFiles: ReadonlySet<string>,
    gitAvailable: boolean,
  ): ContentLedgerEntry {
    const visibility = resolveVisibility(entry.frontmatter);
    const missing = missingPublishedPostFields(entry.frontmatter);
    const dirty =
      gitAvailable &&
      (dirtyFiles.has(`${entry.slug}.md`) || dirtyFiles.has(`${entry.slug}.mdx`));
    const series = typeof entry.frontmatter.series === 'string' ? entry.frontmatter.series.trim() : '';
    const seriesOrder = parseSeriesOrder(entry.frontmatter.seriesOrder);
    return {
      slug: entry.slug,
      title: entry.title,
      type: entry.type,
      group: resolveContentGroup(entry.type),
      stage: deriveContentStage({ visibility, missingFields: missing, dirty }),
      visibility,
      missing: visibility === 'public' ? missing : [],
      dirty,
      ...(series ? { series } : {}),
      seriesOrder,
      publication: {
        currentPublicHash: null,
        publishedHash: null,
        verifiedAt: null,
        indexedHash: null,
        latestAttemptStage: null,
      },
      updatedAt: entry.updatedAt,
    };
  }
}
