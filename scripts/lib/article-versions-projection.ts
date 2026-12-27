/**
 * 文章版本库投影：
 * 1) content/versions → apps/web/src/generated/article-versions.json（供 prerender-web / verify-geo 使用）
 * 2) content/versions → apps/web/src/generated/versions-meta.json（零正文极小索引，供 RouteMetadata 使用）
 * 3) content/versions → apps/web/src/generated/versions/<slug>.json（构建期预渲染 HTML + 预计算 Diff 分片）
 *
 * 纪律（skill article-version-history）：
 * - 只读 content/versions（公开区，只追加），绝不读 content/log（草稿区）。
 * - 版本索引不变量逐篇校验，损坏即构建失败（fail-closed）。
 * - 写入分片前修剪已下架/移除的孤立分片，防止 import.meta.glob 打包过期产物。
 */
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  isArticleVersionIndex,
  isValidContentSlug,
  stripFrontmatterBlock,
  verifyArticleVersionIndex,
  type ArticleVersionIndex,
  type ArticleVersionsProjection,
  type ProjectedArticleVersion,
} from '@walker/shared/content';
import { computeTextDiff, type DiffLine, type TextDiffSummary } from '@walker/shared/diff';
import { demoteBodyHeadings } from '../../apps/web/src/shared/article-outline';
import {
  MAX_VERSION_DIFF_LINES,
  type ArticleVersionMetaEntry,
  type ArticleVersionsMetaProjection,
  type PrecomputedArticleVersionEntry,
  type PrecomputedArticleVersionsShard,
  type PrecomputedVersionDiff,
} from '../../apps/web/src/shared/precomputed-types';
import { writeJsonIfChanged } from './json-artifact';
import {
  articleVersionsJsonPath,
  articleVersionShardJsonPath,
  articleVersionsMetaJsonPath,
  repoRoot,
  webGeneratedVersionsDir,
} from './paths';

function extractVisibleDiffLines(diff: TextDiffSummary): {
  lines: DiffLine[];
  truncatedCount: number;
} {
  const keep = new Set<number>();
  diff.lines.forEach((line, idx) => {
    if (line.type !== 'unchanged') {
      if (idx > 0) keep.add(idx - 1);
      keep.add(idx);
      if (idx + 1 < diff.lines.length) keep.add(idx + 1);
    }
  });
  const selected = diff.lines.filter((_, idx) => keep.has(idx));
  if (selected.length <= MAX_VERSION_DIFF_LINES) {
    return { lines: selected, truncatedCount: 0 };
  }
  return {
    lines: selected.slice(0, MAX_VERSION_DIFF_LINES),
    truncatedCount: selected.length - MAX_VERSION_DIFF_LINES,
  };
}

export function pruneStaleJsonShards(dir: string, activeSlugs: ReadonlySet<string>): number {
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const slug = entry.name.slice(0, -'.json'.length);
    if (!activeSlugs.has(slug)) {
      fs.unlinkSync(path.join(dir, entry.name));
      removed += 1;
    }
  }
  return removed;
}

export function projectArticleVersions(): ArticleVersionsProjection {
  const versionsDir = path.join(repoRoot, 'content/versions');
  const articles: Record<string, ProjectedArticleVersion[]> = {};
  if (fs.existsSync(versionsDir)) {
    for (const name of fs.readdirSync(versionsDir)) {
      if (name === 'blobs' || !isValidContentSlug(name)) continue;
      const slugDir = path.join(versionsDir, name);
      if (!fs.statSync(slugDir).isDirectory()) continue;
      const indexPath = path.join(slugDir, 'index.json');
      if (!fs.existsSync(indexPath)) continue;
      const index = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as unknown;
      if (!isArticleVersionIndex(index)) {
        throw new Error(`article-version-index-invalid: ${name}`);
      }
      const problems = verifyArticleVersionIndex(index);
      if (problems.length > 0) {
        throw new Error(`article-version-index-invalid: ${name}: ${problems.join('；')}`);
      }
      const versions: ProjectedArticleVersion[] = (index as ArticleVersionIndex).versions.map((v) => {
        const blobPath = path.join(versionsDir, 'blobs', `${v.contentHash}.md`);
        if (!fs.existsSync(blobPath)) {
          throw new Error(`article-version-blob-missing: ${name} v${v.version} (${v.contentHash.slice(0, 12)})`);
        }
        const body = fs.readFileSync(blobPath, 'utf8');
        const { data } = matter(body);
        const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : name;
        return {
          version: v.version,
          note: v.note,
          publishedAt: v.publishedAt,
          releaseId: v.releaseId,
          title,
          body,
        };
      });
      if (versions.length > 0) articles[name] = versions;
    }
  }
  return { generatedAt: new Date().toISOString(), articles };
}

export function writeArticleVersionsProjection(): ArticleVersionsProjection {
  const projection = projectArticleVersions();
  const written = writeJsonIfChanged(
    articleVersionsJsonPath,
    projection,
    (value) => (value as { articles?: unknown }).articles,
  );
  if (written) {
    console.log(
      `wrote article-versions → ${articleVersionsJsonPath} (${Object.keys(projection.articles).length} articles)`,
    );
  } else {
    console.log(
      `article-versions unchanged (${Object.keys(projection.articles).length} articles); keep existing`,
    );
  }

  const metaArticles: Record<string, ArticleVersionMetaEntry[]> = {};
  for (const [slug, versions] of Object.entries(projection.articles)) {
    metaArticles[slug] = versions.map((v) => ({
      version: v.version,
      note: v.note,
      publishedAt: v.publishedAt,
      releaseId: v.releaseId ?? '',
      ...(v.title ? { title: v.title } : {}),
    }));
  }
  const metaProjection: ArticleVersionsMetaProjection = {
    generatedAt: projection.generatedAt,
    articles: metaArticles,
  };
  const metaWritten = writeJsonIfChanged(
    articleVersionsMetaJsonPath,
    metaProjection,
    (value) => (value as ArticleVersionsMetaProjection).articles,
  );
  if (metaWritten) {
    console.log(
      `wrote versions-meta → ${articleVersionsMetaJsonPath} (${Object.keys(metaArticles).length} articles)`,
    );
  }

  return projection;
}

export function writeArticleVersionShards(
  projection: ArticleVersionsProjection,
  renderMarkdown: (markdown: string) => string,
): void {
  fs.mkdirSync(webGeneratedVersionsDir, { recursive: true });
  const activeSlugs = new Set(Object.keys(projection.articles));
  const pruned = pruneStaleJsonShards(webGeneratedVersionsDir, activeSlugs);

  let updatedShards = 0;
  for (const [slug, versions] of Object.entries(projection.articles)) {
    const entries: PrecomputedArticleVersionEntry[] = [];
    for (let i = 0; i < versions.length; i += 1) {
      const curr = versions[i]!;
      const strippedCurr = stripFrontmatterBlock(curr.body);
      const html = demoteBodyHeadings(renderMarkdown(strippedCurr));
      let diff: PrecomputedVersionDiff | undefined;
      if (i > 0) {
        const prev = versions[i - 1]!;
        const rawDiff = computeTextDiff(stripFrontmatterBlock(prev.body), strippedCurr);
        const { lines, truncatedCount } = extractVisibleDiffLines(rawDiff);
        diff = {
          prevVersion: prev.version,
          addedCount: rawDiff.addedCount,
          removedCount: rawDiff.removedCount,
          hasChanges: rawDiff.hasChanges,
          lines,
          truncatedCount,
        };
      }
      entries.push({
        version: curr.version,
        note: curr.note,
        publishedAt: curr.publishedAt,
        releaseId: curr.releaseId ?? '',
        ...(curr.title ? { title: curr.title } : {}),
        html,
        ...(diff ? { diff } : {}),
      });
    }
    const shard: PrecomputedArticleVersionsShard = { slug, versions: entries };
    if (writeJsonIfChanged(articleVersionShardJsonPath(slug), shard, (v) => v)) {
      updatedShards += 1;
    }
  }
  console.log(
    `versions shards: ${activeSlugs.size} articles (${updatedShards} updated, ${pruned} pruned)`,
  );
}
