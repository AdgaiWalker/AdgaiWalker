import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { computeTextDiff } from '@walker/shared/diff';
import {
  applyGoodloopInsert,
  applyGoodloopReplace,
  buildGoodloopDocUrl,
  findGoodloopPageByIwalkSlug,
  formatGoodloopIwalkSource,
  isValidGoodloopDocId,
  listGoodloopContainers,
  parseGoodloopSource,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopPublishTarget,
  type GoodloopSlugLocation,
  type GoodloopStatusItemResponse,
  type GoodloopStatusMapResponse,
  type GoodloopTree,
  type GoodloopTreePageSummary,
  type GoodloopTreeResponse,
} from '@walker/shared/goodloop';
import type { ContentDocument } from '../adapters/fs-content-file.repository';
import { ApiError, validationError } from '../common/http-error';
import {
  convertIwalkArticleToGoodloop,
  findReferencedAnchorsInRepo,
} from './goodloop-converter';
import {
  isValidGoodloopRepoDir,
  readFreshGoodloopRepoSnapshot,
  readGoodloopRepoSnapshot,
  readLocalGoodloopDoc,
  type GoodloopDocFileSnapshot,
} from './goodloop-git.plumbing';
import { GoodloopSyncStore } from './goodloop-sync.store';

export interface GoodloopRuntimeConfig {
  repoDir: string | null;
  goodloopOrigin: string;
  iwalkOrigin: string;
  remote: string;
  branch: string;
}

export function buildRecordsBySlug(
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

export function buildTreeSummaries(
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

export function buildGoodloopLinkMaps(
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

export function resolvePublishTarget(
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

@Injectable()
export class GoodloopTreePresenter {
  private lastRemoteFetchAt = 0;

  constructor(
    @Inject(GoodloopSyncStore)
    private readonly store: GoodloopSyncStore,
  ) {}

  resetRemoteFetchCache(): void {
    this.lastRemoteFetchAt = 0;
  }

  async getTree(
    cfg: GoodloopRuntimeConfig,
    sanitizeError: (message: string) => string,
  ): Promise<GoodloopTreeResponse> {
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
        error: sanitizeError(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  async getAllStatuses(
    cfg: GoodloopRuntimeConfig,
    sanitizeError: (message: string) => string,
  ): Promise<GoodloopStatusMapResponse> {
    const treeRes = await this.getTree(cfg, sanitizeError);
    return {
      enabled: treeRes.enabled,
      goodloopOrigin: treeRes.goodloopOrigin,
      recordsByDoc: treeRes.recordsByDoc,
      recordsBySlug: treeRes.recordsBySlug,
      locationsBySlug: treeRes.locationsBySlug,
    };
  }

  async getStatus(
    cfg: GoodloopRuntimeConfig,
    slugOrDoc: string,
    sanitizeError: (message: string) => string,
  ): Promise<GoodloopStatusItemResponse> {
    const key = slugOrDoc.trim();
    const treeRes = await this.getTree(cfg, sanitizeError);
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

  async previewPublish(input: {
    repoDir: string;
    cfg: GoodloopRuntimeConfig;
    article: ContentDocument;
    publicIwalkSlugs: ReadonlySet<string>;
    target?: GoodloopPublishTarget;
  }): Promise<GoodloopPublishPreviewResponse> {
    const { repoDir, cfg, article, publicIwalkSlugs, target } = input;
    const snapshot = await readGoodloopRepoSnapshot(repoDir);
    const { locationsBySlug } = buildTreeSummaries(snapshot.tree, snapshot.docsById, cfg.goodloopOrigin);
    const resolvedTarget = resolvePublishTarget(snapshot.tree, article.slug, target);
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
      throw validationError(error instanceof Error ? error.message : '文章 frontmatter 存在不安全语法');
    }

    const existingDocSnap =
      resolvedTarget.mode === 'replace' || resolvedTarget.mode === 'update'
        ? (snapshot.docsById.get(resolvedTarget.doc) ?? (await readLocalGoodloopDoc(repoDir, resolvedTarget.doc)))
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
}
