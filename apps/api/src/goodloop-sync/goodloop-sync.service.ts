/**
 * Goodloop（goodloop.si）后台发布协调服务：
 * - 单一真相源：deepseek-bot-guide/content/goodloop-tree.json（零数据库表、零 Prisma 迁移）；
 * - 单 Commit 原子推送：复用 runGoodloopAtomicMutation（1 次 non-fast-forward 重试，不碰工作区 .git/index）；
 * - 树查询/只读预览委托 GoodloopTreePresenter，提交计划委托 goodloop-commit-planner，核对委托 GoodloopVerifierService。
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
import { isValidContentSlug, resolveVisibility } from '@walker/shared/content';
import {
  buildGoodloopDocUrl,
  GOODLOOP_DEFAULT_SITE_URL,
  isGoodloopInProgressState,
  isValidGoodloopDocId,
  type GoodloopActionKind,
  type GoodloopMoveRequest,
  type GoodloopMutationResponse,
  type GoodloopPublishPreviewRequest,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopPublishRequest,
  type GoodloopRemoveRequest,
  type GoodloopStatusItemResponse,
  type GoodloopStatusMapResponse,
  type GoodloopTree,
  type GoodloopTreeResponse,
} from '@walker/shared/goodloop';
import { SITE_ORIGIN } from '@walker/shared/i18n';
import { FsContentFileRepository, type ContentDocument } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import { runWithContentLock } from '../common/content-lock-helper';
import { createKeyedLock } from '../common/fs-atomic';
import { ApiError, validationError } from '../common/http-error';
import {
  planGoodloopMoveCommit,
  planGoodloopPublishCommit,
  planGoodloopRemoveCommit,
} from './goodloop-commit-planner';
import {
  isValidGoodloopRepoDir,
  readGoodloopRepoSnapshot,
  runGoodloopAtomicMutation,
} from './goodloop-git.plumbing';
import { GoodloopSyncStore } from './goodloop-sync.store';
import {
  GoodloopTreePresenter,
  resolvePublishTarget,
  type GoodloopRuntimeConfig,
} from './goodloop-tree.presenter';
import {
  GOODLOOP_SERVICE_PORTS,
  GoodloopVerifierService,
  sanitizeGoodloopErrorMessage,
  type GoodloopServicePorts,
} from './goodloop-verifier.service';

export {
  GOODLOOP_SERVICE_PORTS,
  sanitizeGoodloopErrorMessage,
  type GoodloopRuntimeConfig,
  type GoodloopServicePorts,
};

const REPO_MUTATION_LOCK_KEY = 'goodloop-repo';

function defaultResolveGoodloopRepoDir(): string | null {
  const raw = process.env.WALKER_GOODLOOP_REPO_DIR?.trim();
  return raw ? path.resolve(raw) : null;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

@Injectable()
export class GoodloopSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly repoLock = createKeyedLock();
  private readonly resolveRepoDirFn: () => string | null;
  private readonly gitRemote: string;
  private readonly gitBranch: string;
  private readonly presenter: GoodloopTreePresenter;
  private readonly verifier: GoodloopVerifierService;

  constructor(
    @Inject(GoodloopSyncStore) private readonly store: GoodloopSyncStore,
    @Optional() @Inject(FsContentFileRepository) private readonly contentRepo?: FsContentFileRepository,
    @Optional() @Inject(FsContentLock) private readonly contentLock?: FsContentLock,
    @Optional() @Inject(GOODLOOP_SERVICE_PORTS) ports?: GoodloopServicePorts,
    @Optional() @Inject(GoodloopTreePresenter) presenter?: GoodloopTreePresenter,
    @Optional() @Inject(GoodloopVerifierService) verifier?: GoodloopVerifierService,
  ) {
    this.resolveRepoDirFn = ports?.resolveGoodloopRepoDir ?? defaultResolveGoodloopRepoDir;
    this.gitRemote = ports?.remote ?? 'origin';
    this.gitBranch = ports?.branch ?? 'main';
    this.presenter = presenter ?? new GoodloopTreePresenter(store);
    this.verifier = verifier ?? new GoodloopVerifierService(store, ports);
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test' || !this.getRuntimeConfig().repoDir) return;
    void this.resumePendingVerifications().catch(() => undefined);
  }

  onModuleDestroy(): void {
    this.verifier.onModuleDestroy();
  }

  getRuntimeConfig(): GoodloopRuntimeConfig {
    return {
      repoDir: this.resolveRepoDirFn(),
      goodloopOrigin: (process.env.WALKER_GOODLOOP_SITE_URL?.trim() || GOODLOOP_DEFAULT_SITE_URL).replace(/\/+$/, ''),
      iwalkOrigin: (process.env.PUBLIC_SITE_URL?.trim() || SITE_ORIGIN).replace(/\/+$/, ''),
      remote: this.gitRemote,
      branch: this.gitBranch,
    };
  }

  getTree(): Promise<GoodloopTreeResponse> {
    return this.presenter.getTree(this.getRuntimeConfig(), sanitizeGoodloopErrorMessage);
  }

  getAllStatuses(): Promise<GoodloopStatusMapResponse> {
    return this.presenter.getAllStatuses(this.getRuntimeConfig(), sanitizeGoodloopErrorMessage);
  }

  getStatus(slugOrDoc: string): Promise<GoodloopStatusItemResponse> {
    return this.presenter.getStatus(this.getRuntimeConfig(), slugOrDoc, sanitizeGoodloopErrorMessage);
  }

  async reconcile(slugOrDoc: string): Promise<GoodloopMutationResponse> {
    return this.verifier.reconcile(await this.requireEnabledRepoDir(), slugOrDoc);
  }

  resumePendingVerifications(): Promise<void> {
    return this.verifier.resumePendingVerifications();
  }

  async previewPublish(req: GoodloopPublishPreviewRequest): Promise<GoodloopPublishPreviewResponse> {
    const repoDir = await this.requireEnabledRepoDir();
    const article = await this.requireIwalkArticle(req.slug);
    return this.presenter.previewPublish({
      repoDir,
      cfg: this.getRuntimeConfig(),
      article,
      publicIwalkSlugs: await this.collectPublicIwalkSlugs(),
      target: req.target,
    });
  }

  async publish(req: GoodloopPublishRequest): Promise<GoodloopMutationResponse> {
    if (req.confirm !== true) throw validationError('confirm-required');
    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();
    const article = await this.requireIwalkArticle(req.slug);
    const publicIwalkSlugs = await this.collectPublicIwalkSlugs();

    return this.withRepoLock(`goodloop-publish-${article.slug}`, async () => {
      const providedKey = req.idempotencyKey?.trim();
      if (providedKey) {
        const dup = await this.findDeduplicatedByKey(providedKey, repoDir, 'LIVE');
        if (dup) return dup;
      }

      const preflightSnapshot = await readGoodloopRepoSnapshot(repoDir);
      const preflightTarget = resolvePublishTarget(preflightSnapshot.tree, article.slug, req.target);
      const idempotencyKey =
        providedKey ||
        `publish:${article.slug}:${preflightTarget.doc}:${shortHash(`${article.hash}:${JSON.stringify(req.target ?? {})}`)}`;
      const existingRecord = await this.store.get(preflightTarget.doc);
      if (
        existingRecord &&
        existingRecord.idempotencyKey === idempotencyKey &&
        (isGoodloopInProgressState(existingRecord.state) || existingRecord.state === 'LIVE')
      ) {
        return { record: existingRecord, deduplicated: true, tree: preflightSnapshot.tree };
      }

      const targetUrl = buildGoodloopDocUrl(cfg.goodloopOrigin, preflightTarget.doc);
      await this.store.upsert({
        doc: preflightTarget.doc, slug: article.slug, action: 'publish', state: 'COMMITTING',
        idempotencyKey, commit: null, expectedTitle: null, expectedSnippet: null,
        url: targetUrl, lastErrorCode: null, lastErrorMessage: null, updatedAt: new Date().toISOString(),
      });

      const outcome = await runGoodloopAtomicMutation<{
        tree: GoodloopTree; doc: string; title: string; expectedSnippet: string | null; warnings: string[];
      }>({
        repoRoot: repoDir,
        remote: cfg.remote,
        branch: cfg.branch,
        planFromRemote: ({ remoteTip, tree }) =>
          planGoodloopPublishCommit({ repoDir, remoteTip, tree, cfg, article, publicIwalkSlugs, target: req.target }),
      });

      if (!outcome.ok) {
        return this.failMutation({
          doc: preflightTarget.doc, slug: article.slug, action: 'publish', idempotencyKey,
          url: targetUrl, code: outcome.code, status: outcome.status, rawError: outcome.error,
        });
      }

      return this.completeMutation({
        doc: outcome.meta.doc, slug: article.slug, action: 'publish', idempotencyKey,
        commit: outcome.commit, expectedTitle: outcome.meta.title, expectedSnippet: outcome.meta.expectedSnippet,
        url: buildGoodloopDocUrl(cfg.goodloopOrigin, outcome.meta.doc),
        tree: outcome.meta.tree, warnings: outcome.meta.warnings, verify: true,
      });
    });
  }

  async move(req: GoodloopMoveRequest): Promise<GoodloopMutationResponse> {
    if (req.confirm !== true) throw validationError('confirm-required');
    const doc = req.doc.trim();
    if (!isValidGoodloopDocId(doc)) throw validationError(`非法文档标识：${req.doc}`);
    const targetGroupId = req.targetGroupId.trim();
    if (!targetGroupId) throw validationError('必须指定目标格子');

    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();

    return this.withRepoLock(`goodloop-move-${doc}`, async () => {
      const providedKey = req.idempotencyKey?.trim();
      const idempotencyKey = providedKey || `move:${doc}:${targetGroupId}:${shortHash(JSON.stringify(req.position))}`;
      const existingRecord = await this.store.get(doc);
      if (providedKey && existingRecord?.idempotencyKey === idempotencyKey &&
          (isGoodloopInProgressState(existingRecord.state) || existingRecord.state === 'LIVE')) {
        const snap = await readGoodloopRepoSnapshot(repoDir).catch(() => null);
        return { record: existingRecord, deduplicated: true, tree: snap?.tree ?? null };
      }

      const url = buildGoodloopDocUrl(cfg.goodloopOrigin, doc);
      const outcome = await runGoodloopAtomicMutation<{ tree: GoodloopTree; slug: string | null }>({
        repoRoot: repoDir,
        remote: cfg.remote,
        branch: cfg.branch,
        planFromRemote: async ({ tree }) =>
          planGoodloopMoveCommit({ tree, doc, targetGroupId, position: req.position }),
      });

      if (!outcome.ok) {
        return this.failMutation({
          doc, slug: existingRecord?.slug ?? null, action: 'move', idempotencyKey,
          url, code: outcome.code, status: outcome.status, rawError: outcome.error,
        });
      }

      return this.completeMutation({
        doc, slug: outcome.meta.slug, action: 'move', idempotencyKey, commit: outcome.commit,
        expectedTitle: null, expectedSnippet: null, url, tree: outcome.meta.tree, verify: true,
      });
    });
  }

  async remove(req: GoodloopRemoveRequest): Promise<GoodloopMutationResponse> {
    if (req.confirm !== true) throw validationError('confirm-required');
    const doc = req.doc.trim();
    if (!isValidGoodloopDocId(doc)) throw validationError(`非法文档标识：${req.doc}`);

    const repoDir = await this.requireEnabledRepoDir();
    const cfg = this.getRuntimeConfig();

    return this.withRepoLock(`goodloop-remove-${doc}`, async () => {
      const providedKey = req.idempotencyKey?.trim();
      const idempotencyKey = providedKey || `remove:${doc}:${Date.now()}`;
      const existingRecord = await this.store.get(doc);
      if (providedKey && existingRecord?.idempotencyKey === idempotencyKey &&
          (isGoodloopInProgressState(existingRecord.state) || existingRecord.state === 'REMOVED')) {
        const snap = await readGoodloopRepoSnapshot(repoDir).catch(() => null);
        return { record: existingRecord, deduplicated: true, tree: snap?.tree ?? null };
      }

      const url = buildGoodloopDocUrl(cfg.goodloopOrigin, doc);
      const outcome = await runGoodloopAtomicMutation<{ tree: GoodloopTree; slug: string | null; removedFile: boolean }>({
        repoRoot: repoDir,
        remote: cfg.remote,
        branch: cfg.branch,
        planFromRemote: ({ remoteTip, tree }) =>
          planGoodloopRemoveCommit({ repoDir, remoteTip, tree, doc }),
      });

      if (!outcome.ok) {
        return this.failMutation({
          doc, slug: existingRecord?.slug ?? null, action: 'remove', idempotencyKey,
          url, code: outcome.code, status: outcome.status, rawError: outcome.error,
        });
      }

      return this.completeMutation({
        doc, slug: outcome.meta.slug, action: 'remove', idempotencyKey, commit: outcome.commit,
        expectedTitle: null, expectedSnippet: null, removedFile: outcome.meta.removedFile,
        url, tree: outcome.meta.tree, verify: outcome.meta.removedFile,
      });
    });
  }

  private async requireEnabledRepoDir(): Promise<string> {
    const { repoDir } = this.getRuntimeConfig();
    if (!repoDir) {
      throw new ApiError('goodloop-disabled', HttpStatus.SERVICE_UNAVAILABLE, '未配置 WALKER_GOODLOOP_REPO_DIR，Goodloop 发布已关闭');
    }
    if (!(await isValidGoodloopRepoDir(repoDir))) {
      throw new ApiError('goodloop-repo-unavailable', HttpStatus.SERVICE_UNAVAILABLE, 'WALKER_GOODLOOP_REPO_DIR 不是有效的 deepseek-bot-guide Git 仓库或缺少 content/goodloop-tree.json');
    }
    return repoDir;
  }

  private async requireIwalkArticle(slug: string): Promise<ContentDocument> {
    const trimmed = slug.trim();
    if (!isValidContentSlug(trimmed)) throw validationError(`非法文章标识：${slug}`);
    if (!this.contentRepo) throw new ApiError('content-repo-unavailable', HttpStatus.SERVICE_UNAVAILABLE, '内容仓储不可用');
    const doc = await this.contentRepo.getDocument(trimmed);
    if (!doc) throw new ApiError('article-not-found', HttpStatus.NOT_FOUND, `找不到文章：${trimmed}`);
    return doc;
  }

  private async collectPublicIwalkSlugs(): Promise<Set<string>> {
    const out = new Set<string>();
    if (!this.contentRepo) return out;
    for (const doc of await this.contentRepo.listDocuments()) {
      if (resolveVisibility(doc.frontmatter) === 'public') out.add(doc.slug);
    }
    return out;
  }

  private withRepoLock<T>(targetLabel: string, fn: () => Promise<T>): Promise<T> {
    return this.repoLock(REPO_MUTATION_LOCK_KEY, async () => {
      const outcome = await runWithContentLock(this.contentLock, { owner: 'goodloop-sync', targetSlug: targetLabel }, () => fn());
      if (!outcome.acquired) throw new ApiError('goodloop-locked', HttpStatus.CONFLICT, '当前有其他发布任务正在执行，请稍后再试');
      return outcome.value;
    });
  }

  private async findDeduplicatedByKey(
    idempotencyKey: string,
    repoDir: string,
    settledState: 'LIVE' | 'REMOVED',
  ): Promise<GoodloopMutationResponse | null> {
    const all = await this.store.readAll();
    const dup = Object.values(all).find(
      (rec) => rec.idempotencyKey === idempotencyKey && (isGoodloopInProgressState(rec.state) || rec.state === settledState),
    );
    if (!dup) return null;
    const snap = await readGoodloopRepoSnapshot(repoDir).catch(() => null);
    return { record: dup, deduplicated: true, tree: snap?.tree ?? null };
  }

  private async completeMutation(input: {
    doc: string; slug: string | null; action: GoodloopActionKind; idempotencyKey: string;
    commit: string; expectedTitle: string | null; expectedSnippet: string | null;
    removedFile?: boolean; url: string; tree: GoodloopTree; warnings?: string[]; verify: boolean;
  }): Promise<GoodloopMutationResponse> {
    const record: GoodloopPublishRecord = {
      doc: input.doc, slug: input.slug, action: input.action,
      state: input.verify ? 'VERIFYING' : 'REMOVED',
      idempotencyKey: input.idempotencyKey, commit: input.commit,
      expectedTitle: input.expectedTitle, expectedSnippet: input.expectedSnippet,
      ...(input.removedFile === undefined ? {} : { removedFile: input.removedFile }),
      url: input.url, lastErrorCode: null, lastErrorMessage: null, updatedAt: new Date().toISOString(),
    };
    this.presenter.resetRemoteFetchCache();
    await this.store.upsert(record);
    if (input.verify) this.verifier.scheduleLiveVerification(record);
    return { record, tree: input.tree, ...(input.warnings ? { warnings: input.warnings } : {}) };
  }

  private async failMutation(input: {
    doc: string; slug: string | null; action: GoodloopActionKind; idempotencyKey: string;
    url: string; code: string; status: HttpStatus; rawError: string;
  }): Promise<never> {
    const cleanError = sanitizeGoodloopErrorMessage(input.rawError);
    await this.store.upsert({
      doc: input.doc, slug: input.slug, action: input.action, state: 'FAILED',
      idempotencyKey: input.idempotencyKey, commit: null, expectedTitle: null,
      expectedSnippet: null, url: input.url, lastErrorCode: input.code,
      lastErrorMessage: cleanError, updatedAt: new Date().toISOString(),
    });
    throw new ApiError(input.code, input.status, cleanError);
  }
}
