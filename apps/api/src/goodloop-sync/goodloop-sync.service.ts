/**
 * Goodloop（goodloop.si）后台发布领域服务：
 * - 单一真相源：deepseek-bot-guide/content/goodloop-tree.json（零数据库表、零 Prisma 迁移）；
 * - 单 Commit 原子推送：复用 runRemoteTreeMutation（1 次 non-fast-forward 重试，不碰工作区 .git/index）；
 * - 独立开关：允许发布 iwalk 草稿/私密文章至 Goodloop，不修改 iwalk 公开状态；
 * - 上线核对：按 iwalk 相同退避节奏核对 goodloop.si/start/<doc>，超时标 VERIFY_TIMEOUT 支持重试。
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  applyGoodloopInsert,
  applyGoodloopMove,
  applyGoodloopRemove,
  applyGoodloopReplace,
  buildGoodloopDocUrl,
  computeTextDiff,
  findGoodloopPageByDoc,
  findGoodloopPageByIwalkSlug,
  formatGoodloopIwalkSource,
  GOODLOOP_DEFAULT_SITE_URL,
  isGoodloopInProgressState,
  isValidContentSlug,
  isValidGoodloopDocId,
  listGoodloopContainers,
  parseGoodloopSource,
  resolveVisibility,
  SITE_ORIGIN,
  type GoodloopMoveRequest,
  type GoodloopMutationResponse,
  type GoodloopPublishPreviewRequest,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopPublishRequest,
  type GoodloopPublishTarget,
  type GoodloopRemoveRequest,
  type GoodloopSlugLocation,
  type GoodloopStatusItemResponse,
  type GoodloopStatusMapResponse,
  type GoodloopTree,
  type GoodloopTreePageSummary,
  type GoodloopTreeResponse,
} from '@walker/shared';
import { FsContentFileRepository, type ContentDocument } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import { runWithContentLock } from '../common/content-lock-helper';
import { createKeyedLock } from '../common/fs-atomic';
import { ApiError, getApiErrorCode, validationError } from '../common/http-error';
import { KeyedRetryScheduler } from '../common/retry-scheduler';
import {
  convertIwalkArticleToGoodloop,
  findReferencedAnchorsInRepo,
} from './goodloop-converter';
import {
  GOODLOOP_TREE_REL_PATH,
  isValidGoodloopRepoDir,
  readFreshGoodloopRepoSnapshot,
  readGoodloopRepoSnapshot,
  readLocalGoodloopDoc,
  remoteFileExists,
  runGoodloopAtomicMutation,
  serializeGoodloopTree,
  type GoodloopDocFileSnapshot,
} from './goodloop-git.plumbing';
import {
  HttpGoodloopLiveVerifier,
  type GoodloopLiveVerifierPort,
} from './goodloop-sync.remote';
import { GoodloopSyncStore } from './goodloop-sync.store';

export interface GoodloopRuntimeConfig {
  repoDir: string | null;
  goodloopOrigin: string;
  iwalkOrigin: string;
  remote: string;
  branch: string;
}

export interface GoodloopServicePorts {
  liveVerifier?: GoodloopLiveVerifierPort;
  resolveGoodloopRepoDir?: () => string | null;
  verifyBackoffDelaysMs?: readonly number[];
  backoffEnvOverride?: string;
  remote?: string;
  branch?: string;
}

export const GOODLOOP_SERVICE_PORTS = Symbol('GOODLOOP_SERVICE_PORTS');

/** 与 iwalk 内容发布保持完全一致的退避核对节奏 */
const DEFAULT_VERIFY_BACKOFF_MS = [20_000, 30_000, 45_000, 60_000, 60_000, 60_000] as const;
const GOODLOOP_BACKOFF_ENV_VAR = 'WALKER_GOODLOOP_VERIFY_DELAY_MS';
const REPO_MUTATION_LOCK_KEY = 'goodloop-repo';

export function sanitizeGoodloopErrorMessage(message: string): string {
  return message
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]',
    )
    .replace(/(https?:\/\/)[^:@/\s]+:[^@/\s]+@/gi, '$1[REDACTED]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]')
    .slice(0, 300);
}

function defaultResolveGoodloopRepoDir(): string | null {
  const raw = process.env.WALKER_GOODLOOP_REPO_DIR?.trim();
  return raw ? path.resolve(raw) : null;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function buildRecordsBySlug(
  recordsByDoc: Record<string, GoodloopPublishRecord>,
): Record<string, GoodloopPublishRecord> {
  const out: Record<string, GoodloopPublishRecord> = {};
  for (const record of Object.values(recordsByDoc)) {
    if (!record.slug) continue;
    const prev = out[record.slug];
    if (!prev || record.updatedAt >= prev.updatedAt) {
      out[record.slug] = record;
    }
  }
  return out;
}

function buildTreeSummaries(
  tree: GoodloopTree,
  docsById: ReadonlyMap<string, GoodloopDocFileSnapshot>,
  goodloopOrigin: string,
): {
  pageTitles: Record<string, string>;
  pages: GoodloopTreePageSummary[];
  locationsBySlug: Record<string, GoodloopSlugLocation>;
} {
  const pageTitles: Record<string, string> = {};
  const pages: GoodloopTreePageSummary[] = [];
  const locationsBySlug: Record<string, GoodloopSlugLocation> = {};

  for (const container of listGoodloopContainers(tree)) {
    container.pages.forEach((page, index) => {
      const snap = docsById.get(page.doc);
      const title = snap?.title ?? page.doc;
      pageTitles[page.doc] = title;
      const source = parseGoodloopSource(page.source);
      const url = buildGoodloopDocUrl(goodloopOrigin, page.doc);
      pages.push({
        doc: page.doc,
        title,
        groupId: container.id,
        groupTitle: container.title,
        groupPath: container.pathTitles,
        index,
        sourceKind: source.kind,
        sourceSlug: source.kind === 'iwalk' ? source.slug : null,
        url,
        hasMdxComponents: snap?.hasMdxComponents ?? false,
      });
      if (source.kind === 'iwalk') {
        locationsBySlug[source.slug] = {
          slug: source.slug,
          doc: page.doc,
          title,
          groupId: container.id,
          groupTitle: container.title,
          groupPath: container.pathTitles,
          index,
          url,
        };
      }
    });
  }

  return { pageTitles, pages, locationsBySlug };
}

function buildGoodloopLinkMaps(
  tree: GoodloopTree,
  extraEntry?: { slug: string; doc: string },
): { goodloopDocByIwalkSlug: Map<string, string>; goodloopDocIds: Set<string> } {
  const goodloopDocByIwalkSlug = new Map<string, string>();
  const goodloopDocIds = new Set<string>();
  for (const container of listGoodloopContainers(tree)) {
    for (const page of container.pages) {
      goodloopDocIds.add(page.doc);
      const src = parseGoodloopSource(page.source);
      if (src.kind === 'iwalk') {
        goodloopDocByIwalkSlug.set(src.slug, page.doc);
      }
    }
  }
  if (extraEntry) {
    goodloopDocIds.add(extraEntry.doc);
    goodloopDocByIwalkSlug.set(extraEntry.slug, extraEntry.doc);
  }
  return { goodloopDocByIwalkSlug, goodloopDocIds };
}

@Injectable()
export class GoodloopSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly repoLock = createKeyedLock();
  private readonly scheduler = new KeyedRetryScheduler();
  private readonly liveVerifier: GoodloopLiveVerifierPort;
  private readonly resolveRepoDirFn: () => string | null;
  private readonly verifyBackoffDelaysMs: readonly number[];
  private readonly backoffEnvOverride: string;
  private readonly gitRemote: string;
  private readonly gitBranch: string;
  private lastRemoteFetchAt = 0;

  constructor(
    @Inject(GoodloopSyncStore)
    private readonly store: GoodloopSyncStore,
    @Optional()
    @Inject(FsContentFileRepository)
    private readonly contentRepo?: FsContentFileRepository,
    @Optional()
    @Inject(FsContentLock)
    private readonly contentLock?: FsContentLock,
    @Optional()
    @Inject(GOODLOOP_SERVICE_PORTS)
    ports?: GoodloopServicePorts,
  ) {
    this.liveVerifier = ports?.liveVerifier ?? new HttpGoodloopLiveVerifier();
    this.resolveRepoDirFn = ports?.resolveGoodloopRepoDir ?? defaultResolveGoodloopRepoDir;
    this.verifyBackoffDelaysMs = ports?.verifyBackoffDelaysMs ?? DEFAULT_VERIFY_BACKOFF_MS;
    this.backoffEnvOverride = ports?.backoffEnvOverride ?? GOODLOOP_BACKOFF_ENV_VAR;
    this.gitRemote = ports?.remote ?? 'origin';
    this.gitBranch = ports?.branch ?? 'main';
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    if (!this.getRuntimeConfig().repoDir) return;
    void this.resumePendingVerifications().catch(() => undefined);
  }

  onModuleDestroy(): void {
    this.scheduler.clearAll();
  }

  getRuntimeConfig(): GoodloopRuntimeConfig {
    const repoDir = this.resolveRepoDirFn();
    const goodloopOrigin = (
      process.env.WALKER_GOODLOOP_SITE_URL?.trim() || GOODLOOP_DEFAULT_SITE_URL
    ).replace(/\/+$/, '');
    const iwalkOrigin = (
      process.env.PUBLIC_SITE_URL?.trim() || SITE_ORIGIN
    ).replace(/\/+$/, '');
    return {
      repoDir,
      goodloopOrigin,
      iwalkOrigin,
      remote: this.gitRemote,
      branch: this.gitBranch,
    };
  }

  private async requireEnabledRepoDir(): Promise<string> {
    const { repoDir } = this.getRuntimeConfig();
    if (!repoDir) {
      throw new ApiError(
        'goodloop-disabled',
        HttpStatus.SERVICE_UNAVAILABLE,
        '未配置 WALKER_GOODLOOP_REPO_DIR，Goodloop 发布已关闭',
      );
    }
    if (!(await isValidGoodloopRepoDir(repoDir))) {
      throw new ApiError(
        'goodloop-repo-unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
        'WALKER_GOODLOOP_REPO_DIR 不是有效的 deepseek-bot-guide Git 仓库或缺少 content/goodloop-tree.json',
      );
    }
    return repoDir;
  }

  private async requireIwalkArticle(slug: string): Promise<ContentDocument> {
    const trimmed = slug.trim();
    if (!isValidContentSlug(trimmed)) {
      throw validationError(`非法文章标识：${slug}`);
    }
    if (!this.contentRepo) {
      throw new ApiError('content-repo-unavailable', HttpStatus.SERVICE_UNAVAILABLE, '内容仓储不可用');
    }
    const doc = await this.contentRepo.getDocument(trimmed);
    if (!doc) {
      throw new ApiError('article-not-found', HttpStatus.NOT_FOUND, `找不到文章：${trimmed}`);
    }
    return doc;
  }

  private async collectPublicIwalkSlugs(): Promise<Set<string>> {
    const out = new Set<string>();
    if (!this.contentRepo) return out;
    const docs = await this.contentRepo.listDocuments();
    for (const doc of docs) {
      if (resolveVisibility(doc.frontmatter) === 'public') {
        out.add(doc.slug);
      }
    }
    return out;
  }

  private async withRepoLock<T>(targetLabel: string, fn: () => Promise<T>): Promise<T> {
    return this.repoLock(REPO_MUTATION_LOCK_KEY, async () => {
      const outcome = await runWithContentLock(
        this.contentLock,
        { owner: 'goodloop-sync', targetSlug: targetLabel },
        () => fn(),
      );
      if (!outcome.acquired) {
        throw new ApiError(
          'goodloop-locked',
          HttpStatus.CONFLICT,
          '当前有其他发布任务正在执行，请稍后再试',
        );
      }
      return outcome.value;
    });
  }

  async getTree(): Promise<GoodloopTreeResponse> {
    const cfg = this.getRuntimeConfig();
    const recordsByDoc = await this.store.readAll();
    const recordsBySlug = buildRecordsBySlug(recordsByDoc);

    if (!cfg.repoDir) {
      return {
        enabled: false,
        goodloopOrigin: cfg.goodloopOrigin,
        tree: null,
        containers: [],
        pageTitles: {},
        pages: [],
        locationsBySlug: {},
        recordsByDoc,
        recordsBySlug,
        error: null,
      };
    }

    if (!(await isValidGoodloopRepoDir(cfg.repoDir))) {
      return {
        enabled: false,
        goodloopOrigin: cfg.goodloopOrigin,
        tree: null,
        containers: [],
        pageTitles: {},
        pages: [],
        locationsBySlug: {},
        recordsByDoc,
        recordsBySlug,
        error: 'Goodloop 仓库目录不可用或缺少 content/goodloop-tree.json',
      };
    }

    try {
      const now = Date.now();
      const shouldFetch =
        process.env.NODE_ENV === 'test' || now - this.lastRemoteFetchAt >= 5_000;
      const snapshot = await readFreshGoodloopRepoSnapshot(cfg.repoDir, {
        remote: cfg.remote,
        branch: cfg.branch,
        fetch: shouldFetch,
      });
      if (shouldFetch) this.lastRemoteFetchAt = Date.now();
      const { pageTitles, pages, locationsBySlug } = buildTreeSummaries(
        snapshot.tree,
        snapshot.docsById,
        cfg.goodloopOrigin,
      );
      return {
        enabled: true,
        goodloopOrigin: cfg.goodloopOrigin,
        tree: snapshot.tree,
        containers: listGoodloopContainers(snapshot.tree),
        pageTitles,
        pages,
        locationsBySlug,
        recordsByDoc,
        recordsBySlug,
        error: null,
      };
    } catch (error) {
      return {
        enabled: false,
        goodloopOrigin: cfg.goodloopOrigin,
        tree: null,
        containers: [],
        pageTitles: {},
        pages: [],
        locationsBySlug: {},
        recordsByDoc,
        recordsBySlug,
        error: sanitizeGoodloopErrorMessage(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  async getAllStatuses(): Promise<GoodloopStatusMapResponse> {
    const treeRes = await this.getTree();
    return {
      enabled: treeRes.enabled,
      goodloopOrigin: treeRes.goodloopOrigin,
      recordsByDoc: treeRes.recordsByDoc,
      recordsBySlug: treeRes.recordsBySlug,
      locationsBySlug: treeRes.locationsBySlug,
    };
  }

  async getStatus(slugOrDoc: string): Promise<GoodloopStatusItemResponse> {
    const key = slugOrDoc.trim();
    const treeRes = await this.getTree();
    const location = treeRes.locationsBySlug[key] ?? null;
    const record =
      treeRes.recordsBySlug[key] ??
      (location ? treeRes.recordsByDoc[location.doc] : undefined) ??
      treeRes.recordsByDoc[key] ??
      null;
    return {
      enabled: treeRes.enabled,
      goodloopOrigin: treeRes.goodloopOrigin,
      slug: key,
      location,
      record,
    };
  }

  private resolvePublishTarget(
    tree: GoodloopTree,
    slug: string,
    explicitTarget?: GoodloopPublishTarget,
  ): {
    target: GoodloopPublishTarget;
    mode: 'insert' | 'replace' | 'update';
    doc: string;
    groupId: string;
    groupTitle: string;
  } {
    const existing = findGoodloopPageByIwalkSlug(tree, slug);
    const target: GoodloopPublishTarget | undefined =
      explicitTarget ??
      (existing ? { mode: 'replace', doc: existing.page.doc } : undefined);

    if (!target) {
      throw validationError('新文章必须指定发布格子或替换目标页');
    }

    if (target.mode === 'insert') {
      const candidateDoc = existing?.page.doc ?? slug;
      const simulated = applyGoodloopInsert(tree, {
        doc: candidateDoc,
        source: formatGoodloopIwalkSource(slug),
        groupId: target.groupId,
        position: target.position,
      });
      if (!simulated.ok) {
        const status =
          simulated.code === 'doc-already-exists'
            ? HttpStatus.CONFLICT
            : HttpStatus.BAD_REQUEST;
        throw new ApiError(simulated.code, status, simulated.message);
      }
      return {
        target,
        mode: existing ? 'update' : 'insert',
        doc: simulated.page.doc,
        groupId: simulated.groupId,
        groupTitle: simulated.groupTitle,
      };
    }

    if (!isValidGoodloopDocId(target.doc)) {
      throw validationError(`非法目标文档标识：${target.doc}`);
    }
    const simulated = applyGoodloopReplace(tree, {
      doc: target.doc,
      source: formatGoodloopIwalkSource(slug),
    });
    if (!simulated.ok) {
      const status =
        simulated.code === 'target-doc-not-found'
          ? HttpStatus.NOT_FOUND
          : simulated.code === 'slug-already-published-elsewhere'
            ? HttpStatus.CONFLICT
            : HttpStatus.BAD_REQUEST;
      throw new ApiError(simulated.code, status, simulated.message);
    }
    const isSelfUpdate = existing?.page.doc === target.doc;
    return {
      target,
      mode: isSelfUpdate ? 'update' : 'replace',
      doc: target.doc,
      groupId: simulated.groupId,
      groupTitle: simulated.groupTitle,
    };
  }

  /**
   * 严格只读预览：0 磁盘写入、0 Git 变更。
   * 返回转换后正文、新旧对比、替换旧页时的跨页被引用锚点、MDX 组件消失提醒、无法链接的 [[双链]]。
   */
  async previewPublish(req: GoodloopPublishPreviewRequest): Promise<GoodloopPublishPreviewResponse> {
    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();
    const article = await this.requireIwalkArticle(req.slug);
    const snapshot = await readGoodloopRepoSnapshot(repoDir);
    const { locationsBySlug } = buildTreeSummaries(
      snapshot.tree,
      snapshot.docsById,
      cfg.goodloopOrigin,
    );

    const resolvedTarget = this.resolvePublishTarget(snapshot.tree, article.slug, req.target);
    const publicIwalkSlugs = await this.collectPublicIwalkSlugs();
    const { goodloopDocByIwalkSlug, goodloopDocIds } = buildGoodloopLinkMaps(snapshot.tree, {
      slug: article.slug,
      doc: resolvedTarget.doc,
    });

    let converted: ReturnType<typeof convertIwalkArticleToGoodloop>;
    try {
      converted = convertIwalkArticleToGoodloop({
        slug: article.slug,
        rawMarkdown: article.raw,
        iwalkOrigin: cfg.iwalkOrigin,
        goodloopDocByIwalkSlug,
        goodloopDocIds,
        publicIwalkSlugs,
      });
    } catch (error) {
      throw validationError(
        error instanceof Error ? error.message : '文章 frontmatter 存在不安全语法',
      );
    }

    const existingDocSnap =
      resolvedTarget.mode === 'replace' || resolvedTarget.mode === 'update'
        ? (snapshot.docsById.get(resolvedTarget.doc) ??
          (await readLocalGoodloopDoc(repoDir, resolvedTarget.doc)))
        : null;

    const existingMarkdown = existingDocSnap?.raw ?? null;
    const diff = computeTextDiff(existingMarkdown ?? '', converted.markdown);
    const replacedHasComponents = existingDocSnap?.hasMdxComponents ?? false;
    const referencedAnchors =
      resolvedTarget.mode === 'replace' || resolvedTarget.mode === 'update'
        ? await findReferencedAnchorsInRepo(repoDir, resolvedTarget.doc, converted.markdown)
        : [];

    const warnings: string[] = [];
    if (resolvedTarget.mode === 'replace' && replacedHasComponents) {
      warnings.push('旧页面包含交互组件（如一键复制 Prompt / 验收清单），替换后这些组件会移除。');
    }
    const missingAnchors = referencedAnchors.filter((item) => !item.presentInNew);
    if (missingAnchors.length > 0) {
      warnings.push(
        `旧页面有 ${missingAnchors.length} 个被其他页面引用的锚点在新文中不存在：${missingAnchors.map((a) => a.anchor).join('、')}`,
      );
    }
    if (converted.unresolvedWikiLinks.length > 0) {
      warnings.push(
        `有 ${converted.unresolvedWikiLinks.length} 处 [[双链]] 既未发到 Goodloop 也未在 iwalk 公开，将保留纯文字：${converted.unresolvedWikiLinks.map((u) => u.label).join('、')}`,
      );
    }

    return {
      slug: article.slug,
      title: converted.title,
      doc: resolvedTarget.doc,
      url: buildGoodloopDocUrl(cfg.goodloopOrigin, resolvedTarget.doc),
      mode: resolvedTarget.mode,
      targetGroupId: resolvedTarget.groupId,
      targetGroupTitle: resolvedTarget.groupTitle,
      markdown: converted.markdown,
      existingMarkdown,
      diff,
      referencedAnchors,
      unresolvedWikiLinks: converted.unresolvedWikiLinks,
      resolvedWikiLinks: converted.resolvedWikiLinks,
      replacedHasComponents,
      existingLocation: locationsBySlug[article.slug] ?? null,
      warnings,
    };
  }

  async publish(req: GoodloopPublishRequest): Promise<GoodloopMutationResponse> {
    if (req.confirm !== true) {
      throw validationError('confirm-required');
    }
    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();
    const article = await this.requireIwalkArticle(req.slug);
    const publicIwalkSlugs = await this.collectPublicIwalkSlugs();

    return this.withRepoLock(`goodloop-publish-${article.slug}`, async () => {
      const providedKey = req.idempotencyKey?.trim();
      if (providedKey) {
        const all = await this.store.readAll();
        const dup = Object.values(all).find(
          (rec) =>
            rec.idempotencyKey === providedKey &&
            (isGoodloopInProgressState(rec.state) || rec.state === 'LIVE'),
        );
        if (dup) {
          const snap = await readGoodloopRepoSnapshot(repoDir).catch(() => null);
          return { record: dup, deduplicated: true, tree: snap?.tree ?? null };
        }
      }

      const preflightSnapshot = await readGoodloopRepoSnapshot(repoDir);
      const preflightTarget = this.resolvePublishTarget(
        preflightSnapshot.tree,
        article.slug,
        req.target,
      );
      const idempotencyKey =
        providedKey ||
        `publish:${article.slug}:${preflightTarget.doc}:${shortHash(`${article.hash}:${JSON.stringify(req.target ?? {})}`)}`;

      const existingRecord = await this.store.get(preflightTarget.doc);
      if (
        existingRecord &&
        existingRecord.idempotencyKey === idempotencyKey &&
        (isGoodloopInProgressState(existingRecord.state) || existingRecord.state === 'LIVE')
      ) {
        return {
          record: existingRecord,
          deduplicated: true,
          tree: preflightSnapshot.tree,
        };
      }

      const targetUrl = buildGoodloopDocUrl(cfg.goodloopOrigin, preflightTarget.doc);
      const nowIso = new Date().toISOString();
      await this.store.upsert({
        doc: preflightTarget.doc,
        slug: article.slug,
        action: 'publish',
        state: 'COMMITTING',
        idempotencyKey,
        commit: null,
        expectedTitle: null,
        expectedSnippet: null,
        url: targetUrl,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: nowIso,
      });

      const outcome = await runGoodloopAtomicMutation<{
        tree: GoodloopTree;
        doc: string;
        title: string;
        expectedSnippet: string | null;
        warnings: string[];
      }>({
        repoRoot: repoDir,
        remote: cfg.remote,
        branch: cfg.branch,
        planFromRemote: async ({ remoteTip, tree }) => {
          let resolved: ReturnType<GoodloopSyncService['resolvePublishTarget']>;
          try {
            resolved = this.resolvePublishTarget(tree, article.slug, req.target);
          } catch (error) {
            const apiErr = error instanceof ApiError ? error : null;
            return {
              kind: 'abort',
              code: getApiErrorCode(error) ?? 'invalid-publish-target',
              status: apiErr?.getStatus() ?? HttpStatus.BAD_REQUEST,
              error: apiErr?.message ?? (error instanceof Error ? error.message : String(error)),
            };
          }

          const sourcePublic = resolveVisibility(article.frontmatter) === 'public';
          const mutated =
            resolved.target.mode === 'insert'
              ? applyGoodloopInsert(tree, {
                  doc: resolved.doc,
                  source: formatGoodloopIwalkSource(article.slug),
                  sourcePublic,
                  groupId: resolved.target.groupId,
                  position: resolved.target.position,
                })
              : applyGoodloopReplace(tree, {
                  doc: resolved.doc,
                  source: formatGoodloopIwalkSource(article.slug),
                  sourcePublic,
                });

          if (!mutated.ok) {
            return {
              kind: 'abort',
              code: mutated.code,
              status:
                mutated.code === 'target-doc-not-found'
                  ? HttpStatus.NOT_FOUND
                  : mutated.code === 'doc-already-exists' ||
                      mutated.code === 'slug-already-published-elsewhere'
                    ? HttpStatus.CONFLICT
                    : HttpStatus.BAD_REQUEST,
              error: mutated.message,
            };
          }

          const { goodloopDocByIwalkSlug, goodloopDocIds } = buildGoodloopLinkMaps(mutated.tree);
          let converted: ReturnType<typeof convertIwalkArticleToGoodloop>;
          try {
            converted = convertIwalkArticleToGoodloop({
              slug: article.slug,
              rawMarkdown: article.raw,
              iwalkOrigin: cfg.iwalkOrigin,
              goodloopDocByIwalkSlug,
              goodloopDocIds,
              publicIwalkSlugs,
            });
          } catch (error) {
            return {
              kind: 'abort',
              code: 'invalid-article-frontmatter',
              status: HttpStatus.BAD_REQUEST,
              error: error instanceof Error ? error.message : '文章 frontmatter 解析失败',
            };
          }

          const mdRel = `docs/${resolved.doc}.md`;
          const mdxRel = `docs/${resolved.doc}.mdx`;
          const remove: string[] = [];
          if (await remoteFileExists(repoDir, remoteTip, mdxRel)) {
            remove.push(mdxRel);
          }

          const warnings: string[] = [];
          if (converted.unresolvedWikiLinks.length > 0) {
            warnings.push(
              `有 ${converted.unresolvedWikiLinks.length} 处未公开双链已保留纯文字`,
            );
          }

          const commitMessage =
            resolved.mode === 'replace'
              ? `goodloop: 替换 ${resolved.doc} (来源 iwalk:${article.slug})`
              : resolved.mode === 'update'
                ? `goodloop: 更新 ${resolved.doc} (来源 iwalk:${article.slug})`
                : `goodloop: 发布 ${article.slug} 至 ${resolved.groupId}`;

          return {
            kind: 'commit',
            plan: {
              upsert: [
                { relPath: mdRel, content: converted.markdown },
                { relPath: GOODLOOP_TREE_REL_PATH, content: serializeGoodloopTree(mutated.tree) },
              ],
              remove,
              message: commitMessage,
              meta: {
                tree: mutated.tree,
                doc: resolved.doc,
                title: converted.title,
                expectedSnippet: converted.expectedSnippet,
                warnings,
              },
            },
          };
        },
      });

      if (!outcome.ok) {
        const cleanError = sanitizeGoodloopErrorMessage(outcome.error);
        await this.store.upsert({
          doc: preflightTarget.doc,
          slug: article.slug,
          action: 'publish',
          state: 'FAILED',
          idempotencyKey,
          commit: null,
          expectedTitle: null,
          expectedSnippet: null,
          url: targetUrl,
          lastErrorCode: outcome.code,
          lastErrorMessage: cleanError,
          updatedAt: new Date().toISOString(),
        });
        throw new ApiError(outcome.code, outcome.status, cleanError);
      }

      const finalDoc = outcome.meta.doc;
      const finalUrl = buildGoodloopDocUrl(cfg.goodloopOrigin, finalDoc);
      const record: GoodloopPublishRecord = {
        doc: finalDoc,
        slug: article.slug,
        action: 'publish',
        state: 'VERIFYING',
        idempotencyKey,
        commit: outcome.commit,
        expectedTitle: outcome.meta.title,
        expectedSnippet: outcome.meta.expectedSnippet,
        url: finalUrl,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: new Date().toISOString(),
      };
      this.lastRemoteFetchAt = 0;
      await this.store.upsert(record);
      this.scheduleLiveVerification(record);

      return {
        record,
        tree: outcome.meta.tree,
        warnings: outcome.meta.warnings,
      };
    });
  }

  async move(req: GoodloopMoveRequest): Promise<GoodloopMutationResponse> {
    if (req.confirm !== true) {
      throw validationError('confirm-required');
    }
    const doc = req.doc.trim();
    if (!isValidGoodloopDocId(doc)) {
      throw validationError(`非法文档标识：${req.doc}`);
    }
    const targetGroupId = req.targetGroupId.trim();
    if (!targetGroupId) {
      throw validationError('必须指定目标格子');
    }

    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();

    return this.withRepoLock(`goodloop-move-${doc}`, async () => {
      const idempotencyKey =
        req.idempotencyKey?.trim() ||
        `move:${doc}:${targetGroupId}:${shortHash(JSON.stringify(req.position))}`;

      const existingRecord = await this.store.get(doc);
      if (
        req.idempotencyKey?.trim() &&
        existingRecord &&
        existingRecord.idempotencyKey === idempotencyKey &&
        (isGoodloopInProgressState(existingRecord.state) || existingRecord.state === 'LIVE')
      ) {
        const snap = await readGoodloopRepoSnapshot(repoDir).catch(() => null);
        return { record: existingRecord, deduplicated: true, tree: snap?.tree ?? null };
      }

      const url = buildGoodloopDocUrl(cfg.goodloopOrigin, doc);

      const outcome = await runGoodloopAtomicMutation<{
        tree: GoodloopTree;
        slug: string | null;
      }>({
        repoRoot: repoDir,
        remote: cfg.remote,
        branch: cfg.branch,
        planFromRemote: async ({ tree }) => {
          const mutated = applyGoodloopMove(tree, {
            doc,
            targetGroupId,
            position: req.position,
          });
          if (!mutated.ok) {
            return {
              kind: 'abort',
              code: mutated.code,
              status:
                mutated.code === 'target-doc-not-found'
                  ? HttpStatus.NOT_FOUND
                  : HttpStatus.BAD_REQUEST,
              error: mutated.message,
            };
          }
          const src = parseGoodloopSource(mutated.page.source);
          return {
            kind: 'commit',
            plan: {
              upsert: [
                { relPath: GOODLOOP_TREE_REL_PATH, content: serializeGoodloopTree(mutated.tree) },
              ],
              message: `goodloop: 移动 ${doc} 至 ${targetGroupId}`,
              meta: {
                tree: mutated.tree,
                slug: src.kind === 'iwalk' ? src.slug : null,
              },
            },
          };
        },
      });

      if (!outcome.ok) {
        const cleanError = sanitizeGoodloopErrorMessage(outcome.error);
        await this.store.upsert({
          doc,
          slug: existingRecord?.slug ?? null,
          action: 'move',
          state: 'FAILED',
          idempotencyKey,
          commit: null,
          expectedTitle: null,
          expectedSnippet: null,
          url,
          lastErrorCode: outcome.code,
          lastErrorMessage: cleanError,
          updatedAt: new Date().toISOString(),
        });
        throw new ApiError(outcome.code, outcome.status, cleanError);
      }

      const record: GoodloopPublishRecord = {
        doc,
        slug: outcome.meta.slug,
        action: 'move',
        state: 'VERIFYING',
        idempotencyKey,
        commit: outcome.commit,
        expectedTitle: null,
        expectedSnippet: null,
        url,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: new Date().toISOString(),
      };
      this.lastRemoteFetchAt = 0;
      await this.store.upsert(record);
      this.scheduleLiveVerification(record);

      return { record, tree: outcome.meta.tree };
    });
  }

  async remove(req: GoodloopRemoveRequest): Promise<GoodloopMutationResponse> {
    if (req.confirm !== true) {
      throw validationError('confirm-required');
    }
    const doc = req.doc.trim();
    if (!isValidGoodloopDocId(doc)) {
      throw validationError(`非法文档标识：${req.doc}`);
    }

    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();

    return this.withRepoLock(`goodloop-remove-${doc}`, async () => {
      const idempotencyKey = req.idempotencyKey?.trim() || `remove:${doc}:${Date.now()}`;
      const existingRecord = await this.store.get(doc);
      if (
        req.idempotencyKey?.trim() &&
        existingRecord &&
        existingRecord.idempotencyKey === idempotencyKey &&
        (isGoodloopInProgressState(existingRecord.state) || existingRecord.state === 'REMOVED')
      ) {
        const snap = await readGoodloopRepoSnapshot(repoDir).catch(() => null);
        return { record: existingRecord, deduplicated: true, tree: snap?.tree ?? null };
      }

      const url = buildGoodloopDocUrl(cfg.goodloopOrigin, doc);

      const outcome = await runGoodloopAtomicMutation<{
        tree: GoodloopTree;
        slug: string | null;
        removedFile: boolean;
      }>({
        repoRoot: repoDir,
        remote: cfg.remote,
        branch: cfg.branch,
        planFromRemote: async ({ remoteTip, tree }) => {
          const mutated = applyGoodloopRemove(tree, doc);
          if (!mutated.ok) {
            return {
              kind: 'abort',
              code: mutated.code,
              status: HttpStatus.NOT_FOUND,
              error: mutated.message,
            };
          }
          const src = parseGoodloopSource(mutated.removed.source);
          const remove: string[] = [];
          let removedFile = false;

          // iwalk 来源页面删除 docs/<doc>.md（及残余 .mdx）；原有页面仅从树里移出，保留文档文件
          if (src.kind === 'iwalk') {
            for (const ext of ['.md', '.mdx'] as const) {
              const rel = `docs/${doc}${ext}`;
              if (await remoteFileExists(repoDir, remoteTip, rel)) {
                remove.push(rel);
                removedFile = true;
              }
            }
          }

          return {
            kind: 'commit',
            plan: {
              upsert: [
                { relPath: GOODLOOP_TREE_REL_PATH, content: serializeGoodloopTree(mutated.tree) },
              ],
              remove,
              message:
                src.kind === 'iwalk'
                  ? `goodloop: 移出并删除 ${doc} (来源 iwalk:${src.slug})`
                  : `goodloop: 从目录移出原有页面 ${doc}（保留文件）`,
              meta: {
                tree: mutated.tree,
                slug: src.kind === 'iwalk' ? src.slug : null,
                removedFile,
              },
            },
          };
        },
      });

      if (!outcome.ok) {
        const cleanError = sanitizeGoodloopErrorMessage(outcome.error);
        await this.store.upsert({
          doc,
          slug: existingRecord?.slug ?? null,
          action: 'remove',
          state: 'FAILED',
          idempotencyKey,
          commit: null,
          expectedTitle: null,
          expectedSnippet: null,
          url,
          lastErrorCode: outcome.code,
          lastErrorMessage: cleanError,
          updatedAt: new Date().toISOString(),
        });
        throw new ApiError(outcome.code, outcome.status, cleanError);
      }

      const needsAbsentCheck = outcome.meta.removedFile;
      const record: GoodloopPublishRecord = {
        doc,
        slug: outcome.meta.slug,
        action: 'remove',
        state: needsAbsentCheck ? 'VERIFYING' : 'REMOVED',
        idempotencyKey,
        commit: outcome.commit,
        expectedTitle: null,
        expectedSnippet: null,
        removedFile: outcome.meta.removedFile,
        url,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: new Date().toISOString(),
      };
      this.lastRemoteFetchAt = 0;
      await this.store.upsert(record);
      if (needsAbsentCheck) {
        this.scheduleLiveVerification(record);
      }

      return { record, tree: outcome.meta.tree };
    });
  }

  private async runLiveVerifyOnce(record: GoodloopPublishRecord): Promise<{
    verified: boolean;
    nextRecord: GoodloopPublishRecord;
  }> {
    const mode = record.action === 'remove' && record.removedFile ? 'absent' : 'present';
    const result = await this.liveVerifier.verifyLivePage({
      url: record.url,
      mode,
      expectedTitle: mode === 'present' ? record.expectedTitle : null,
      expectedSnippet: mode === 'present' ? record.expectedSnippet : null,
    });

    if (result.ok) {
      const nextState = record.action === 'remove' ? 'REMOVED' : 'LIVE';
      const updated = await this.store.update(record.doc, (current) => ({
        ...(current ?? record),
        state: nextState,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: new Date().toISOString(),
      }));
      return { verified: true, nextRecord: updated };
    }

    return {
      verified: false,
      nextRecord: {
        ...record,
        lastErrorCode: result.reason ?? 'goodloop-not-live-yet',
        lastErrorMessage: sanitizeGoodloopErrorMessage(
          result.reason ?? 'Goodloop 页面尚未检测到更新',
        ),
        updatedAt: new Date().toISOString(),
      },
    };
  }

  private scheduleLiveVerification(record: GoodloopPublishRecord): void {
    const key = record.doc;
    this.scheduler.schedule(
      key,
      this.verifyBackoffDelaysMs,
      async () => {
        const latest = await this.store.get(record.doc);
        if (!latest || latest.idempotencyKey !== record.idempotencyKey || latest.state !== 'VERIFYING') {
          return true;
        }
        const check = await this.runLiveVerifyOnce(latest);
        return check.verified;
      },
      {
        overrideEnvVar: this.backoffEnvOverride,
        onExhausted: async (err) => {
          const latest = await this.store.get(record.doc);
          if (!latest || latest.idempotencyKey !== record.idempotencyKey || latest.state !== 'VERIFYING') {
            return;
          }
          const detail = err
            ? sanitizeGoodloopErrorMessage(err instanceof Error ? err.message : String(err))
            : 'Goodloop 页面尚未生效，可点击重试核对';
          await this.store.upsert({
            ...latest,
            state: 'VERIFY_TIMEOUT',
            lastErrorCode: 'goodloop-verify-timeout',
            lastErrorMessage: detail,
            updatedAt: new Date().toISOString(),
          });
        },
      },
    );
  }

  async reconcile(slugOrDoc: string): Promise<GoodloopMutationResponse> {
    const key = slugOrDoc.trim();
    if (!key) {
      throw validationError('必须提供 doc 或 slug');
    }
    const repoDir = await this.requireEnabledRepoDir();
    const snapshot = await readGoodloopRepoSnapshot(repoDir);
    const all = await this.store.readAll();
    const bySlug = buildRecordsBySlug(all);
    const location = findGoodloopPageByIwalkSlug(snapshot.tree, key);
    const record =
      all[key] ??
      bySlug[key] ??
      (location ? all[location.page.doc] : undefined) ??
      null;

    if (!record) {
      throw new ApiError('goodloop-record-not-found', HttpStatus.NOT_FOUND, `找不到 Goodloop 发布记录：${key}`);
    }

    const check = await this.runLiveVerifyOnce(record);
    if (check.verified) {
      this.scheduler.cancel(record.doc);
      return { record: check.nextRecord, tree: snapshot.tree };
    }

    const updated = await this.store.upsert({
      ...check.nextRecord,
      state: 'VERIFY_TIMEOUT',
      lastErrorCode: check.nextRecord.lastErrorCode ?? 'goodloop-verify-timeout',
      lastErrorMessage: check.nextRecord.lastErrorMessage ?? 'Goodloop 页面尚未生效，可稍后重试',
      updatedAt: new Date().toISOString(),
    });
    return { record: updated, tree: snapshot.tree };
  }

  async resumePendingVerifications(): Promise<void> {
    const pending = await this.store.listInProgress();
    for (const record of pending) {
      if (record.state === 'VERIFYING') {
        this.scheduleLiveVerification(record);
      } else if (record.state === 'COMMITTING') {
        // 进程在提交阶段中断：转为 FAILED 提示人工核对后重试
        await this.store.upsert({
          ...record,
          state: 'FAILED',
          lastErrorCode: 'goodloop-commit-interrupted',
          lastErrorMessage: '上次发布在提交阶段中断，请确认树状态后重试',
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }
}
