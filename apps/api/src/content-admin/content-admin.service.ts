/** 管理端内容应用服务 — 读取文件仓储，人工保存委托给受审计 mutation service。 */
import { Injectable, Inject, Optional, HttpStatus } from '@nestjs/common';
import matter from 'gray-matter';
import type {
  ContentDeleteMode,
  ContentDeleteResult,
  ContentImportResult,
  ContentSocialStats,
  SeriesMutationResult,
  SocialShareRecord,
} from '@walker/shared/content';
import { computeTextDiff } from '@walker/shared/diff';
import { validateProjectMetadata } from '@walker/shared/ops';
import { resolveBoundContentRepo } from '../adapters/content-log-dir';
import {
  commitMultipleContentFiles,
  deleteSingleArticle,
  discardLocalDraft,
  isTrackedInHead,
  removeRemoteVersionTag,
  } from '../adapters/git-content-plumbing';
import { sha256Hex } from '../common/crypto';
import { runWithContentLock } from '../common/content-lock-helper';
import { ApiError } from '../common/http-error';
import { newId } from '../common/ids';
import { ContentSyncService } from '../content-sync/content-sync.service';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { FsContentLock } from '../adapters/fs-content-lock';
import { ContentMutationService } from '../content-mutation/content-mutation.service';
import { FsArticleVersionStore } from '../adapters/fs-article-version-store';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { R2LiveContentPublisher } from '../adapters/r2-live-content.publisher';
import {
  exportContentBundle,
  importContentBundle,
  type ContentExportOptions,
  type ContentExportResult,
} from './content-bundle-io';
import {
  extractSeriesDocMeta,
  parseSeriesMutationOp,
  planSeriesMutation,
} from './content-series.helper';
import {
  recordContentSocialShare,
} from './content-social-shares';
import {
  deleteArticleTranslation,
  getArticleTranslation,
  listArticleTranslations,
  publishArticleTranslation,
  saveArticleTranslation,
  type TranslationServiceDeps,
} from './content-translations.helper';

const SAVE_ERROR_MAP: Record<string, [HttpStatus, string]> = {
  'content-log-unavailable': [HttpStatus.SERVICE_UNAVAILABLE, '内容目录不可用'],
};

@Injectable()
export class ContentAdminService {
  constructor(
    @Inject(FsContentFileRepository)
    private readonly files: FsContentFileRepository,
    @Inject(ContentMutationService)
    private readonly mutations: ContentMutationService,
    @Optional() @Inject(FsArticleVersionStore)
    private readonly versions?: FsArticleVersionStore,
    @Optional() @Inject(PrismaAdapter)
    private readonly prisma?: PrismaAdapter,
    @Optional() @Inject(FsContentLock)
    private readonly contentLock?: FsContentLock,
    @Optional() @Inject(ContentSyncService)
    private readonly syncService?: ContentSyncService,
    @Optional() @Inject(R2LiveContentPublisher)
    private readonly livePublisher?: R2LiveContentPublisher,
  ) {}

  async get(slug: string) {
    const doc = await this.files.get(slug);
    if (!doc) {
      throw new ApiError('content-not-found', HttpStatus.NOT_FOUND, '内容不存在');
    }
    return doc;
  }

  private async writeAudit(action: string, slug: string, outcome: string, beforeHash?: string | null, afterHash?: string | null) {
    const client = this.prisma?.getClient();
    if (!client) return;
    await client.auditRecord.create({
      data: {
        id: newId(),
        actor: 'owner',
        action,
        targetType: 'content',
        targetId: slug,
        outcome,
        beforeHash: beforeHash ?? null,
        afterHash: afterHash ?? null,
        requestId: newId(),
      },
    }).catch(() => undefined);
  }

  private async withContentWriteLock<T>(owner: string, fn: (heldLockId?: string) => Promise<T>): Promise<T> {
    const locked = await runWithContentLock(
      this.contentLock,
      { owner, ttlMs: 60_000 },
      (record) => fn(record?.payload.lockId),
      { checkIsLockedFirst: true },
    );
    if (!locked.acquired) {
      throw new ApiError(
        'content-locked',
        HttpStatus.CONFLICT,
        locked.reason === 'already-locked' ? '工作区正在发布或同步，请稍后重试' : '获取内容锁失败，请稍后重试',
      );
    }
    return locked.value;
  }

  /**
   * 对称删除与草稿放弃（全部受同一内容锁保护）：
   * - 未入 HEAD 的本地草稿仅删盘；
   * - 已入 GitHub HEAD 的文章通过无工作树 Plumbing 提交删除（保留 content/versions 历史）；
   * - discard-draft 将本地已改草稿还原回 HEAD 线上版。
   */
  async deleteDoc(slug: string, mode: ContentDeleteMode = 'auto'): Promise<ContentDeleteResult> {
    const doc = await this.get(slug);
    const repoRoot = await resolveBoundContentRepo('log');

    if (mode === 'discard-draft') {
      if (!repoRoot) {
        throw new ApiError('git-unavailable', HttpStatus.CONFLICT, '当前内容目录未绑定 Git 版本库，无法还原线上版');
      }
      return this.withContentWriteLock('content-admin-discard-draft', async () => {
        const restored = await discardLocalDraft({ repoRoot, slug, ext: doc.ext });
        if (!restored.ok) throw new ApiError('content-not-tracked', HttpStatus.CONFLICT, restored.error || '无法还原');
        await this.writeAudit('content.discard-draft', slug, 'restored', doc.hash, sha256Hex(restored.restoredRaw!));
        return { ok: true, slug, scope: 'discard-draft', message: '已放弃未上线修改，恢复为线上版本' };
      });
    }

    const tracked = repoRoot ? await isTrackedInHead(repoRoot, slug, doc.ext) : false;
    if (!tracked) {
      if (mode === 'remote') {
        throw new ApiError('git-unavailable', HttpStatus.CONFLICT, '该文章尚未推送到 GitHub，无需远端下架');
      }
      return this.withContentWriteLock('content-admin-delete-draft', async () => {
        const deleted = await this.files.delete(slug);
        if (!deleted) throw new ApiError('content-delete-failed', HttpStatus.INTERNAL_SERVER_ERROR, '删除内容文件失败');
        await this.writeAudit('content.delete', slug, 'deleted', doc.hash);
        return { ok: true, slug, scope: 'local-draft', message: '已删除本地草稿' };
      });
    }

    if (mode === 'local-draft') {
      throw new ApiError('content-tracked-in-git', HttpStatus.CONFLICT, '文章已同步至 GitHub，不能仅删本地；请放弃修改或确认全网下架');
    }

    return this.withContentWriteLock('content-admin-delete', async () => {
      const res = await deleteSingleArticle({ repoRoot: repoRoot!, slug, ext: doc.ext });
      if (!res.ok) {
        if (res.conflict) throw new ApiError('content-delete-conflict', HttpStatus.CONFLICT, res.error || '远端已修改该文章，请先同步');
        throw new ApiError('content-delete-remote-failed', HttpStatus.BAD_GATEWAY, res.error || '远端下架删除失败');
      }
      await this.writeAudit('content.delete', slug, res.scope === 'remote' ? 'deleted-remote' : 'deleted', doc.hash, res.commit ?? null);
      if (res.scope === 'remote') {
        if (res.commit) await this.livePublisher?.publishFromCommit(res.commit, repoRoot!);
        this.syncService?.scheduleSnapshotSync();
      }
      return {
        ok: true,
        slug,
        scope: res.scope,
        commit: res.commit ?? null,
        message: res.scope === 'remote' ? '已从 GitHub 删除并触发网站下架（历史版本已保留）' : '已删除本地草稿',
      };
    });
  }

  /** 导出单篇 Markdown、指定系列合集/内容包或全站 `walker-content-bundle/v1` 内容包。 */
  exportContent(options?: ContentExportOptions): Promise<ContentExportResult> {
    return exportContentBundle({
      list: () => this.files.list(),
      listDocuments: () => this.files.listDocuments(),
      get: (target) => this.get(target),
      findExisting: (target) => this.files.get(target),
    }, options);
  }

  /** 批量或单篇受控导入（支持 dryRun 预览、skip/overwrite 冲突策略与包签名校验）。 */
  importContent(rawBody: unknown): Promise<ContentImportResult> {
    const isDryRun = Boolean(
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) && (rawBody as { dryRun?: unknown }).dryRun,
    );
    const run = (heldLockId?: string) =>
      importContentBundle({
        findExisting: (target) => this.files.get(target),
        save: (target, raw, expectedHash) => this.save(target, raw, expectedHash, heldLockId),
        writeAudit: (action, target, outcome) => this.writeAudit(action, target, outcome),
      }, rawBody);
    return isDryRun ? run() : this.withContentWriteLock('content-admin-import', run);
  }

  /** 批量系列维护（重排 / 重命名 / 解散）：Tracked 文章原子提交远端，本地草稿仅写盘，受同一内容锁保护。 */
  async mutateSeries(rawBody: unknown): Promise<SeriesMutationResult> {
    const op = parseSeriesMutationOp(rawBody);
    const repoRoot = await resolveBoundContentRepo('log');

    return this.withContentWriteLock('content-admin-series', async (heldLockId) => {
      const docs = (await this.files.listDocuments()).map(extractSeriesDocMeta);
      const { targetSeries, commitMessage, updates } = planSeriesMutation(op, docs);

      if (updates.length === 0) {
        await this.writeAudit(`content.series.${op.action}`, targetSeries, 'noop');
        return {
          ok: true,
          action: op.action,
          series: targetSeries,
          affectedSlugs: [],
          commit: null,
          publishedRemote: false,
          message: `系列「${targetSeries}」已是最新状态，无需修改`,
        };
      }

      const tracked: typeof updates = [];
      const untracked: typeof updates = [];
      for (const item of updates) {
        if (repoRoot && (await isTrackedInHead(repoRoot, item.slug, item.ext))) {
          tracked.push(item);
        } else {
          untracked.push(item);
        }
      }

      let commit: string | null = null;
      let publishedRemote = false;
      if (tracked.length > 0 && repoRoot) {
        const res = await commitMultipleContentFiles({
          repoRoot,
          files: tracked.map((item) => ({ slug: item.slug, ext: item.ext, rawContent: item.nextRaw })),
          message: commitMessage,
        });
        if (!res.ok) {
          if (res.conflict) {
            throw new ApiError('content-series-conflict', HttpStatus.CONFLICT, res.error || '远端已修改系列成员，请先同步');
          }
          throw new ApiError('content-series-remote-failed', HttpStatus.BAD_GATEWAY, res.error || '系列远端提交失败');
        }
        commit = res.commit ?? null;
        publishedRemote = true;
        if (commit) await this.livePublisher?.publishFromCommit(commit, repoRoot);
        this.syncService?.scheduleSnapshotSync();
      }

      for (const item of untracked) {
        await this.save(item.slug, item.nextRaw, item.currentHash, heldLockId);
      }

      const affectedSlugs = updates.map((item) => item.slug);
      await this.writeAudit(`content.series.${op.action}`, targetSeries, affectedSlugs.join(','), null, commit);

      return {
        ok: true,
        action: op.action,
        series: targetSeries,
        affectedSlugs,
        commit,
        publishedRemote,
        message: publishedRemote
          ? `已更新系列「${targetSeries}」共 ${affectedSlugs.length} 篇（其中 ${tracked.length} 篇已原子推送远端）`
          : `已更新系列「${targetSeries}」共 ${affectedSlugs.length} 篇本地草稿`,
      };
    });
  }

  async save(slug: string, raw: string, expectedHash: string | null, heldLockId?: string) {
    let parsedData: Record<string, unknown> | null = null;
    try {
      const parsed = matter(raw);
      parsedData = (parsed.data ?? {}) as Record<string, unknown>;
    } catch {
      // 语法异常由后续流程或门禁捕获
    }

    if (parsedData?.type === 'project') {
      const validation = validateProjectMetadata(parsedData);
      if (!validation.valid) {
        throw new ApiError(
          'invalid-project-fields',
          HttpStatus.BAD_REQUEST,
          `项目字段校验失败：${validation.errors.join('，')}`,
        );
      }
    }

    try {
      return await this.mutations.saveManual({
        slug,
        raw,
        expectedHash,
        actor: 'owner',
        requestId: newId(),
        heldLockId,
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      const msg = e instanceof Error ? e.message : 'save-failed';
      const mapped = SAVE_ERROR_MAP[msg];
      if (mapped) {
        throw new ApiError(msg, mapped[0], mapped[1]);
      }
      throw new ApiError('content-save-failed', HttpStatus.INTERNAL_SERVER_ERROR, msg);
    }
  }

  private requireVersions(): FsArticleVersionStore {
    if (!this.versions) {
      throw new ApiError('article-versions-unavailable', HttpStatus.SERVICE_UNAVAILABLE, '版本库不可用');
    }
    return this.versions;
  }

  private async requireVersionBody(versions: FsArticleVersionStore, contentHash: string): Promise<string> {
    const body = await versions.readBody(contentHash);
    if (body === null) {
      throw new ApiError('article-version-body-missing', HttpStatus.INTERNAL_SERVER_ERROR, '版本正文缺失');
    }
    return body;
  }

  /** 列版本（不带正文） */
  async listVersions(slug: string) {
    const index = await this.requireVersions().readIndex(slug);
    return { slug, versions: index ? [...index.versions].reverse() : [] };
  }

  /** 删除测试版本 Tag（至少保留一版；若已进 Git 版本库则同步推送主分支） */
  async deleteVersionTag(slug: string, version: number) {
    const versions = this.requireVersions();
    const repoRoot = await resolveBoundContentRepo('versions');
    return this.withContentWriteLock('content-admin-delete-version-tag', async () => {
      let next = null;
      if (repoRoot) {
        const remote = await removeRemoteVersionTag({ repoRoot, slug, version });
        if (!remote.ok) {
          if (remote.code !== 'article-version-not-found') {
            throw new ApiError(remote.code || 'version-tag-delete-failed', remote.code === 'cannot-remove-only-version' ? HttpStatus.BAD_REQUEST : HttpStatus.BAD_GATEWAY, remote.error || '删除版本标签失败');
          }
        } else next = remote.index ?? null;
      }
      if (!next) next = await versions.removeVersionTag(slug, version);
      await this.writeAudit('content.version.delete', slug, `v${version}`);
      return { ok: true, slug, versions: [...next.versions].reverse() };
    });
  }

  /** 看某版（带正文） */
  async getVersion(slug: string, version: number) {
    const versions = this.requireVersions();
    const index = await versions.readIndex(slug);
    const entry = index?.versions.find((v) => v.version === version);
    if (!index || !entry) {
      throw new ApiError('article-version-not-found', HttpStatus.NOT_FOUND, '找不到该版本');
    }
    const body = await this.requireVersionBody(versions, entry.contentHash);
    return { slug, version: entry, body };
  }

  /** 比两版（diff 现算，不落盘） */
  async diffVersions(slug: string, a: number, b: number) {
    const versions = this.requireVersions();
    const index = await versions.readIndex(slug);
    const va = index?.versions.find((v) => v.version === a);
    const vb = index?.versions.find((v) => v.version === b);
    if (!va || !vb) {
      throw new ApiError('article-version-not-found', HttpStatus.NOT_FOUND, '找不到该版本');
    }
    const [bodyA, bodyB] = await Promise.all([
      this.requireVersionBody(versions, va.contentHash),
      this.requireVersionBody(versions, vb.contentHash),
    ]);
    return { slug, a: va, b: vb, diff: computeTextDiff(bodyA, bodyB) };
  }

  recordSocialShare(
    slug: string,
    payload: { channel?: string; angle?: string; note?: string; actor?: string },
  ): Promise<{ ok: boolean; record: SocialShareRecord; stats: ContentSocialStats }> {
    return recordContentSocialShare({ ensureDoc: (target) => this.get(target), prisma: this.prisma }, slug, payload);
  }

  private translationDeps(): TranslationServiceDeps {
    return {
      files: this.files,
      withContentWriteLock: (owner, fn) => this.withContentWriteLock(owner, () => fn()),
      writeAudit: (action, targetId, outcome, beforeHash, afterHash) =>
        this.writeAudit(action, targetId, outcome, beforeHash, afterHash),
      scheduleSnapshotSync: () => this.syncService?.scheduleSnapshotSync(),
      publishLiveFromCommit: (commit, repoRoot) => this.livePublisher?.publishFromCommit(commit, repoRoot),
    };
  }

  listTranslations(slug: string) {
    return listArticleTranslations(this.translationDeps(), slug);
  }

  getTranslation(slug: string, locale: string) {
    return getArticleTranslation(this.translationDeps(), slug, locale);
  }

  saveTranslation(slug: string, locale: string, raw: string, expectedHash: string | null) {
    return saveArticleTranslation(this.translationDeps(), slug, locale, raw, expectedHash);
  }

  publishTranslation(slug: string, locale: string, body?: { confirm?: unknown }) {
    return publishArticleTranslation(this.translationDeps(), slug, locale, body);
  }

  deleteTranslation(slug: string, locale: string, body?: { confirm?: unknown }) {
    return deleteArticleTranslation(this.translationDeps(), slug, locale, body);
  }
}
