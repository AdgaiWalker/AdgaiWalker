import {
  HttpStatus } from '@nestjs/common';
import {
  buildContentBundle,
  CONTENT_BUNDLE_FORMAT,
  isValidContentSlug,
  MAX_CONTENT_IMPORT_ITEMS,
  normalizeLf,
  renderSeriesAnthologyMarkdown,
  sortSeriesMembers,
  verifyContentBundle,
  type ContentBundle,
  type ContentImportConflictPolicy,
  type ContentImportItemInput,
  type ContentImportItemResult,
  type ContentImportRequest,
  type ContentImportResult,
  type SeriesMarkdownExport,
} from '@walker/shared/content';
import { sha256Hex } from '../common/crypto';
import { ApiError,
  validationError } from '../common/http-error';
import type { ContentDocument, ContentFileDetail,
  ContentFileMeta,
} from '../adapters/fs-content-file.repository';
import { extractSeriesDocMeta } from './content-series.helper';

export interface ContentBundleIoDeps {
  list: () => Promise<ContentFileMeta[]>;
  listDocuments?: () => Promise<ContentDocument[]>;
  get: (slug: string) => Promise<ContentFileDetail>;
  findExisting: (slug: string) => Promise<ContentFileDetail | null>;
  save: (slug: string, raw: string, expectedHash: string | null) => Promise<ContentFileDetail>;
  writeAudit: (action: string, slug: string, outcome: string) => Promise<void>;
}

export type ContentExportOptions =
  | string
  | { slug?: string; series?: string; format?: 'bundle' | 'markdown' };

export type ContentExportResult =
  | ContentBundle
  | SeriesMarkdownExport
  | { slug: string; ext: '.md' | '.mdx'; sha256: string; raw: string; updatedAt: string };

/** 导出单篇 Markdown、指定系列合集/内容包或全站 `walker-content-bundle/v1` 内容包。 */
export async function exportContentBundle(
  deps: Pick<ContentBundleIoDeps, 'list' | 'listDocuments' | 'get' | 'findExisting'>,
  options?: ContentExportOptions,
): Promise<ContentExportResult> {
  const slug = typeof options === 'string' ? options : options?.slug;
  const series = typeof options === 'string' ? undefined : options?.series;
  const format = typeof options === 'string' ? undefined : options?.format;

  if (slug && series) {
    throw validationError('slug 与 series 不能同时指定');
  }
  if (slug) {
    const doc = await deps.get(slug);
    return { slug: doc.slug, ext: doc.ext, sha256: doc.hash, raw: doc.raw, updatedAt: doc.updatedAt };
  }
  if (format === 'markdown' && !series) {
    throw validationError('导出 Markdown 合集必须指定 series');
  }

  const valid: Array<ContentFileDetail | ContentDocument> = deps.listDocuments
    ? await deps.listDocuments()
    : (await Promise.all((await deps.list()).map((m) => deps.findExisting(m.slug))))
        .filter((d): d is ContentFileDetail => Boolean(d));

  if (series) {
    const matched = valid.map(extractSeriesDocMeta).filter((d) => d.series === series);
    if (matched.length === 0) {
      throw new ApiError('series-not-found', HttpStatus.NOT_FOUND, `找不到系列「${series}」`);
    }
    const sorted = sortSeriesMembers(matched);
    if (format === 'markdown') {
      return renderSeriesAnthologyMarkdown(
        series,
        sorted.map((d) => ({
          slug: d.slug,
          title: d.title,
          date: d.date,
          seriesOrder: d.seriesOrder,
          raw: d.raw,
        })),
        sha256Hex,
      );
    }
    return buildContentBundle(
      sorted.map((d) => ({ slug: d.slug, ext: d.ext, raw: d.raw, updatedAt: d.updatedAt })),
      sha256Hex,
      undefined,
      { series },
    );
  }

  return buildContentBundle(
    valid.map((d) => ({ slug: d.slug, ext: d.ext, raw: d.raw, updatedAt: d.updatedAt })),
    sha256Hex,
  );
}

function parseValidatedImportRequest(rawBody: unknown): {
  items: ContentImportItemInput[];
  policy: ContentImportConflictPolicy;
  dryRun: boolean;
} {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw validationError('导入请求必须是 JSON 对象');
  }
  const req = rawBody as Partial<ContentImportRequest & ContentBundle>;
  if (req.format === CONTENT_BUNDLE_FORMAT || req.bundleHash) {
    const checked = verifyContentBundle(rawBody, sha256Hex);
    if (!checked.ok) throw validationError(checked.error);
  }
  if (!Array.isArray(req.items)) throw validationError('导入必须提供 items 数组');
  if (req.items.length > MAX_CONTENT_IMPORT_ITEMS) {
    throw validationError(`单次最多导入 ${MAX_CONTENT_IMPORT_ITEMS} 篇文章`);
  }
  return {
    items: req.items,
    policy: req.conflictPolicy === 'overwrite' ? 'overwrite' : 'skip',
    dryRun: Boolean(req.dryRun),
  };
}

async function processImportEntry(
  deps: Pick<ContentBundleIoDeps, 'findExisting' | 'save'>,
  entry: Partial<ContentImportItemInput> | null | undefined,
  policy: ContentImportConflictPolicy,
  dryRun: boolean,
): Promise<ContentImportItemResult> {
  const slug = typeof entry?.slug === 'string' ? entry.slug.trim() : '';
  const raw = typeof entry?.raw === 'string' ? normalizeLf(entry.raw) : '';
  if (!isValidContentSlug(slug)) {
    return { slug: slug || '(invalid)', status: 'error', message: 'slug 须为小写 ascii 短横线' };
  }
  if (!raw.trimStart().startsWith('---')) {
    return { slug, status: 'error', message: '正文须以 YAML frontmatter --- 开头' };
  }
  const nextHash = sha256Hex(raw);
  const existing = await deps.findExisting(slug);
  if (existing && existing.hash === nextHash) {
    return { slug, status: 'unchanged', hash: nextHash };
  }
  if (existing && policy === 'skip') {
    return { slug, status: 'skip', hash: existing.hash, message: '已存在同 slug 文章，按策略跳过' };
  }
  if (dryRun) {
    return { slug, status: existing ? 'update' : 'create', hash: nextHash };
  }
  try {
    const saved = await deps.save(slug, raw, existing ? existing.hash : null);
    return { slug, status: existing ? 'update' : 'create', hash: saved.hash };
  } catch (e) {
    return { slug, status: 'error', message: e instanceof Error ? e.message : '导入保存失败' };
  }
}

/** 批量或单篇受控导入（支持 dryRun 预览、skip/overwrite 冲突策略与包签名校验）。 */
export async function importContentBundle(
  deps: Pick<ContentBundleIoDeps, 'findExisting' | 'save' | 'writeAudit'>,
  rawBody: unknown,
): Promise<ContentImportResult> {
  const { items: rawItems, policy, dryRun } = parseValidatedImportRequest(rawBody);
  const items: ContentImportItemResult[] = [];
  const counts = { create: 0, update: 0, unchanged: 0, skip: 0, error: 0 };

  for (const entry of rawItems) {
    const result = await processImportEntry(deps, entry, policy, dryRun);
    counts[result.status] += 1;
    items.push(result);
  }

  if (!dryRun) {
    await deps.writeAudit(
      'content.import',
      'bundle',
      `created:${counts.create},updated:${counts.update},skipped:${counts.skip},failed:${counts.error}`,
    );
  }
  return {
    ok: counts.error === 0,
    dryRun,
    total: rawItems.length,
    created: counts.create,
    updated: counts.update,
    unchanged: counts.unchanged,
    skipped: counts.skip,
    failed: counts.error,
    items,
  };
}
