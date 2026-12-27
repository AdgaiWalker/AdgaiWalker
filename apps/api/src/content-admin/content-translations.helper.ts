/**
 * 管理端多语言译文读写、L3 确认发布与对称删除 helper。
 * 保持 ContentAdminService 精炼，并与主文章共用同一内容锁与审计链路。
 */
import { HttpStatus } from '@nestjs/common';
import {
  deriveTranslationStatus,
  isSecondaryLocale,
  SECONDARY_LOCALES,
  type AdminTranslationDetail,
  type AdminTranslationSummary,
  type SecondaryLocale,
  type TranslationPublishResult,
} from '@walker/shared/i18n';
import { resolveBoundContentRepo } from '../adapters/content-log-dir';
import {
  FsContentFileRepository,
  type ContentDocument,
  type ContentTranslationFile,
} from '../adapters/fs-content-file.repository';
import {
  deleteSingleTranslation,
  isTranslationTrackedInHead,
  publishSingleTranslation,
} from '../adapters/git-content-plumbing';
import { ApiError, validationError } from '../common/http-error';

export interface TranslationServiceDeps {
  files: FsContentFileRepository;
  withContentWriteLock: <T>(owner: string, fn: () => Promise<T>) => Promise<T>;
  writeAudit: (
    action: string,
    targetId: string,
    outcome: string,
    beforeHash?: string | null,
    afterHash?: string | null,
  ) => Promise<void>;
  scheduleSnapshotSync?: () => void;
  publishLiveFromCommit?: (commit: string | null | undefined, repoRoot?: string) => Promise<unknown> | undefined;
}

function assertLocale(raw: string): SecondaryLocale {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!isSecondaryLocale(clean)) {
    throw validationError('不支持的译文语言');
  }
  return clean;
}

async function requirePrimaryDoc(files: FsContentFileRepository, slug: string): Promise<ContentDocument> {
  const doc = await files.getDocument(slug);
  if (!doc) {
    throw new ApiError('content-not-found', HttpStatus.NOT_FOUND, '主文章不存在');
  }
  return doc;
}

function sourceSummaryOf(doc: ContentDocument): string {
  const raw = doc.frontmatter.summary ?? doc.frontmatter.description;
  return typeof raw === 'string' ? raw.trim() : '';
}

function toDetail(
  slug: string,
  locale: SecondaryLocale,
  source: ContentDocument,
  tr: ContentTranslationFile | null,
): AdminTranslationDetail {
  const status = deriveTranslationStatus(Boolean(tr), tr?.sourceHash ?? '', source.hash);
  return {
    slug,
    locale,
    exists: Boolean(tr),
    status,
    title: tr?.title ?? '',
    summary: tr?.summary ?? '',
    sourceHash: tr?.sourceHash ?? '',
    updatedAt: tr?.updatedAt ?? '',
    raw: tr?.raw ?? '',
    hash: tr?.hash ?? null,
    body: tr?.body ?? '',
    sourceCurrentHash: source.hash,
    sourceTitle: source.title,
    sourceSummary: sourceSummaryOf(source),
  };
}

export async function listArticleTranslations(
  deps: TranslationServiceDeps,
  slug: string,
): Promise<{ slug: string; sourceHash: string; items: AdminTranslationSummary[] }> {
  const source = await requirePrimaryDoc(deps.files, slug);
  const items = await Promise.all(
    SECONDARY_LOCALES.map(async (locale): Promise<AdminTranslationSummary> => {
      const tr = await deps.files.getTranslation(slug, locale);
      const status = deriveTranslationStatus(Boolean(tr), tr?.sourceHash ?? '', source.hash);
      return {
        locale,
        exists: Boolean(tr),
        status,
        title: tr?.title ?? '',
        summary: tr?.summary ?? '',
        sourceHash: tr?.sourceHash ?? '',
        updatedAt: tr?.updatedAt ?? '',
      };
    }),
  );
  return { slug, sourceHash: source.hash, items };
}

export async function getArticleTranslation(
  deps: TranslationServiceDeps,
  slug: string,
  rawLocale: string,
): Promise<AdminTranslationDetail> {
  const locale = assertLocale(rawLocale);
  const source = await requirePrimaryDoc(deps.files, slug);
  const tr = await deps.files.getTranslation(slug, locale);
  return toDetail(slug, locale, source, tr);
}

export async function saveArticleTranslation(
  deps: TranslationServiceDeps,
  slug: string,
  rawLocale: string,
  raw: string,
  expectedHash: string | null,
): Promise<AdminTranslationDetail> {
  const locale = assertLocale(rawLocale);
  const source = await requirePrimaryDoc(deps.files, slug);
  return deps.withContentWriteLock(`content-translation-save:${locale}`, async () => {
    const saved = await deps.files.saveTranslation(slug, locale, raw, expectedHash);
    await deps.writeAudit(`content.translation.save.${locale}`, slug, 'saved', expectedHash, saved.hash);
    return toDetail(slug, locale, source, saved);
  });
}

export async function publishArticleTranslation(
  deps: TranslationServiceDeps,
  slug: string,
  rawLocale: string,
  body: { confirm?: unknown } | undefined,
): Promise<TranslationPublishResult> {
  if (body?.confirm !== true) {
    throw validationError('发布译文必须显式确认（confirm: true）');
  }
  const locale = assertLocale(rawLocale);
  await requirePrimaryDoc(deps.files, slug);
  const tr = await deps.files.getTranslation(slug, locale);
  if (!tr) {
    throw new ApiError('translation-not-found', HttpStatus.NOT_FOUND, '尚未保存该语言译文，请先保存后再发布');
  }
  const repoRoot = await resolveBoundContentRepo('log');
  if (!repoRoot) {
    throw new ApiError('git-unavailable', HttpStatus.CONFLICT, '当前内容目录未绑定 Git 版本库，无法推送译文');
  }
  return deps.withContentWriteLock(`content-translation-publish:${locale}`, async () => {
    const res = await publishSingleTranslation({
      repoRoot,
      slug,
      locale,
      rawContent: tr.raw,
    });
    if (!res.ok) {
      if (res.conflict) {
        throw new ApiError('content-publish-conflict', HttpStatus.CONFLICT, res.error || '远端译文已变化，请先同步');
      }
      throw new ApiError('content-publish-failed', HttpStatus.BAD_GATEWAY, res.error || '发布译文失败');
    }
    await deps.writeAudit(`content.translation.publish.${locale}`, slug, res.noop ? 'noop' : 'published', tr.hash, res.commit ?? null);
    if (res.commit) await deps.publishLiveFromCommit?.(res.commit, repoRoot);
    deps.scheduleSnapshotSync?.();
    return {
      ok: true,
      slug,
      locale,
      commit: res.commit,
      noop: res.noop,
    };
  });
}

export async function deleteArticleTranslation(
  deps: TranslationServiceDeps,
  slug: string,
  rawLocale: string,
  body: { confirm?: unknown } | undefined,
): Promise<{ ok: true; slug: string; locale: SecondaryLocale; scope: 'local-draft' | 'remote'; commit?: string }> {
  if (body?.confirm !== true) {
    throw validationError('删除译文必须显式确认（confirm: true）');
  }
  const locale = assertLocale(rawLocale);
  await requirePrimaryDoc(deps.files, slug);
  const tr = await deps.files.getTranslation(slug, locale);
  if (!tr) {
    throw new ApiError('translation-not-found', HttpStatus.NOT_FOUND, '译文不存在');
  }
  const repoRoot = await resolveBoundContentRepo('log');
  const tracked = repoRoot ? await isTranslationTrackedInHead(repoRoot, slug, locale) : false;

  if (!tracked || !repoRoot) {
    return deps.withContentWriteLock(`content-translation-delete:${locale}`, async () => {
      await deps.files.deleteTranslation(slug, locale);
      await deps.writeAudit(`content.translation.delete.${locale}`, slug, 'deleted-local', tr.hash, null);
      return { ok: true, slug, locale, scope: 'local-draft' };
    });
  }

  return deps.withContentWriteLock(`content-translation-delete:${locale}`, async () => {
    const res = await deleteSingleTranslation({ repoRoot, slug, locale });
    if (!res.ok) {
      if (res.conflict) {
        throw new ApiError('content-delete-conflict', HttpStatus.CONFLICT, res.error || '远端译文已变化，请先同步');
      }
      throw new ApiError('content-delete-remote-failed', HttpStatus.BAD_GATEWAY, res.error || '删除远端译文失败');
    }
    await deps.writeAudit(`content.translation.delete.${locale}`, slug, res.scope === 'remote' ? 'deleted-remote' : 'deleted-local', tr.hash, res.commit ?? null);
    if (res.scope === 'remote') {
      if (res.commit) await deps.publishLiveFromCommit?.(res.commit, repoRoot);
      deps.scheduleSnapshotSync?.();
    }
    return { ok: true, slug, locale, scope: res.scope, commit: res.commit };
  });
}
