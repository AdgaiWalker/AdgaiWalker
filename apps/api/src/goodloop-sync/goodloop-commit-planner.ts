import { HttpStatus } from '@nestjs/common';
import { resolveVisibility } from '@walker/shared/content';
import {
  applyGoodloopInsert,
  applyGoodloopMove,
  applyGoodloopRemove,
  applyGoodloopReplace,
  formatGoodloopIwalkSource,
  parseGoodloopSource,
  type GoodloopMovePosition,
  type GoodloopPublishRequest,
  type GoodloopTree,
} from '@walker/shared/goodloop';
import type { ContentDocument } from '../adapters/fs-content-file.repository';
import { ApiError, getApiErrorCode } from '../common/http-error';
import { convertIwalkArticleToGoodloop } from './goodloop-converter';
import {
  GOODLOOP_TREE_REL_PATH,
  remoteFileExists,
  serializeGoodloopTree,
} from './goodloop-git.plumbing';
import {
  buildGoodloopLinkMaps,
  resolvePublishTarget,
  type GoodloopRuntimeConfig,
} from './goodloop-tree.presenter';

export async function planGoodloopPublishCommit(input: {
  repoDir: string;
  remoteTip: string;
  tree: GoodloopTree;
  cfg: GoodloopRuntimeConfig;
  article: ContentDocument;
  publicIwalkSlugs: ReadonlySet<string>;
  target?: GoodloopPublishRequest['target'];
}) {
  const { repoDir, remoteTip, tree, cfg, article, publicIwalkSlugs, target } = input;
  let resolved: ReturnType<typeof resolvePublishTarget>;
  try {
    resolved = resolvePublishTarget(tree, article.slug, target);
  } catch (error) {
    const apiErr = error instanceof ApiError ? error : null;
    return {
      kind: 'abort' as const,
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
      kind: 'abort' as const,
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
      kind: 'abort' as const,
      code: 'invalid-article-frontmatter',
      status: HttpStatus.BAD_REQUEST,
      error: error instanceof Error ? error.message : '文章 frontmatter 解析失败',
    };
  }

  const mdxRel = `docs/${resolved.doc}.mdx`;
  const remove = (await remoteFileExists(repoDir, remoteTip, mdxRel)) ? [mdxRel] : [];
  const warnings =
    converted.unresolvedWikiLinks.length > 0
      ? [`有 ${converted.unresolvedWikiLinks.length} 处未公开双链已保留纯文字`]
      : [];
  const message =
    resolved.mode === 'replace'
      ? `goodloop: 替换 ${resolved.doc} (来源 iwalk:${article.slug})`
      : resolved.mode === 'update'
        ? `goodloop: 更新 ${resolved.doc} (来源 iwalk:${article.slug})`
        : `goodloop: 发布 ${article.slug} 至 ${resolved.groupId}`;

  return {
    kind: 'commit' as const,
    plan: {
      upsert: [
        { relPath: `docs/${resolved.doc}.md`, content: converted.markdown },
        { relPath: GOODLOOP_TREE_REL_PATH, content: serializeGoodloopTree(mutated.tree) },
      ],
      remove,
      message,
      meta: {
        tree: mutated.tree,
        doc: resolved.doc,
        title: converted.title,
        expectedSnippet: converted.expectedSnippet,
        warnings,
      },
    },
  };
}

export function planGoodloopMoveCommit(input: {
  tree: GoodloopTree;
  doc: string;
  targetGroupId: string;
  position: GoodloopMovePosition;
}) {
  const mutated = applyGoodloopMove(input.tree, {
    doc: input.doc,
    targetGroupId: input.targetGroupId,
    position: input.position,
  });
  if (!mutated.ok) {
    return {
      kind: 'abort' as const,
      code: mutated.code,
      status: mutated.code === 'target-doc-not-found' ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
      error: mutated.message,
    };
  }
  const src = parseGoodloopSource(mutated.page.source);
  return {
    kind: 'commit' as const,
    plan: {
      upsert: [{ relPath: GOODLOOP_TREE_REL_PATH, content: serializeGoodloopTree(mutated.tree) }],
      message: `goodloop: 移动 ${input.doc} 至 ${input.targetGroupId}`,
      meta: { tree: mutated.tree, slug: src.kind === 'iwalk' ? src.slug : null },
    },
  };
}

export async function planGoodloopRemoveCommit(input: {
  repoDir: string;
  remoteTip: string;
  tree: GoodloopTree;
  doc: string;
}) {
  const mutated = applyGoodloopRemove(input.tree, input.doc);
  if (!mutated.ok) {
    return {
      kind: 'abort' as const,
      code: mutated.code,
      status: HttpStatus.NOT_FOUND,
      error: mutated.message,
    };
  }
  const src = parseGoodloopSource(mutated.removed.source);
  const remove: string[] = [];
  if (src.kind === 'iwalk') {
    for (const ext of ['.md', '.mdx'] as const) {
      const rel = `docs/${input.doc}${ext}`;
      if (await remoteFileExists(input.repoDir, input.remoteTip, rel)) remove.push(rel);
    }
  }
  return {
    kind: 'commit' as const,
    plan: {
      upsert: [{ relPath: GOODLOOP_TREE_REL_PATH, content: serializeGoodloopTree(mutated.tree) }],
      remove,
      message:
        src.kind === 'iwalk'
          ? `goodloop: 移出并删除 ${input.doc} (来源 iwalk:${src.slug})`
          : `goodloop: 从目录移出原有页面 ${input.doc}（保留文件）`,
      meta: {
        tree: mutated.tree,
        slug: src.kind === 'iwalk' ? src.slug : null,
        removedFile: remove.length > 0,
      },
    },
  };
}
