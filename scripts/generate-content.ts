/**
 * generate-content — 扫描 content/log → apps/web/src/generated/content.json
 * 依赖：gray-matter、paths
 * 触发：pnpm content:gen / build-web / dev:web
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  comparePostsByActivityDesc,
  extractSummaryFromRaw,
  getBrowseItems,
  projectPublicContentItem,
  toLiveIndexItem,
  type GeneratedContentItem,
} from '@walker/shared/content';
import {
  buildKnowledgeGraph,
  extractContextualBacklinks,
  extractOutgoingSlugs,
  GRAPH_DEFAULT_BROWSE_PATH,
} from '@walker/shared/graph';
import {
  DEFAULT_LOCALE,
  extractTranslationMeta,
  SECONDARY_LOCALES,
  type GeneratedTranslationItem,
  type SecondaryLocale,
} from '@walker/shared/i18n';
import { normalizeLegacyBody, publicManifest } from '@walker/shared/ops';
import { buildArticleOutline, demoteBodyHeadings, type TocItem } from '../apps/web/src/shared/article-outline';
import { getSeriesNeighbors } from '../apps/web/src/shared/content-series';
import type { PrecomputedPostShard } from '../apps/web/src/shared/precomputed-types';
import {
  pruneStaleJsonShards,
  writeArticleVersionShards,
  writeArticleVersionsProjection,
} from './lib/article-versions-projection';
import {
  loadContentCreatedDates,
  readRepoHeadCommit,
  readRepoHeadCommitTimestamp,
  readRepoRecentCommits,
} from './lib/git-created';
import { writeJsonIfChanged } from './lib/json-artifact';
import {
  buildMetaJsonPath,
  contentBodiesJsonPath,
  contentIndexJsonPath,
  contentJsonPath,
  contentLogDir,
  contentTranslationDir,
  contentTranslationsJsonPath,
  graphJsonPath,
  postShardJsonPath,
  repoRoot,
  webGeneratedDir,
  webGeneratedPostsDir,
} from './lib/paths';
import { createMarkdownRenderer } from './lib/prerender-html';

export type ContentItem = GeneratedContentItem;

fs.mkdirSync(webGeneratedDir, { recursive: true });
const versionsProjection = writeArticleVersionsProjection();

const docs: ContentItem[] = [];
if (fs.existsSync(contentLogDir)) {
  for (const entry of fs.readdirSync(contentLogDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(md|mdx)$/i.test(entry.name)) continue;
    const file = entry.name;
    const raw = fs.readFileSync(path.join(contentLogDir, file), 'utf8');
    const { data, content } = matter(raw);
    const slug = file.replace(/\.(md|mdx)$/i, '');
    const versions = versionsProjection.articles[slug] ?? [];
    const projected = projectPublicContentItem({
      slug,
      raw,
      data: (data ?? {}) as Record<string, unknown>,
      content,
      versions,
    });
    if (projected) docs.push(projected);
  }
}

docs.sort(comparePostsByActivityDesc);

const generatedAt = new Date().toISOString();
const contentWritten = writeJsonIfChanged(
  contentJsonPath,
  { generatedAt, items: docs },
  (value) => (value as { items?: unknown }).items,
);
if (contentWritten) {
  console.log(`wrote ${docs.length} items -> ${contentJsonPath}`);
} else {
  console.log(`content unchanged (${docs.length} items); keep existing content.json`);
}

const indexItems = docs.map(toLiveIndexItem);
const indexWritten = writeJsonIfChanged(
  contentIndexJsonPath,
  { generatedAt, items: indexItems },
  (value) => (value as { items?: unknown }).items,
);
if (indexWritten) {
  console.log(`wrote ${indexItems.length} index items -> ${contentIndexJsonPath}`);
} else {
  console.log(`content-index unchanged (${indexItems.length} items); keep existing content-index.json`);
}

const bodiesBySlug: Record<string, string> = {};
for (const doc of docs) {
  bodiesBySlug[doc.slug] = doc.body;
}
const bodiesWritten = writeJsonIfChanged(
  contentBodiesJsonPath,
  { generatedAt, bodies: bodiesBySlug },
  (value) => (value as { bodies?: unknown }).bodies,
);
if (bodiesWritten) {
  console.log(`wrote ${docs.length} bodies -> ${contentBodiesJsonPath}`);
} else {
  console.log(`content-bodies unchanged (${docs.length} bodies); keep existing content-bodies.json`);
}

// ---- 多语言译文产物（content/log/<locale>/<slug>.md；Fail-Closed 仅纳入公开主文对应译文）----
const publicSlugSet = new Set(docs.map((doc) => doc.slug));
const translationsBySlug = new Map<string, Partial<Record<SecondaryLocale, GeneratedTranslationItem>>>();
for (const locale of SECONDARY_LOCALES) {
  const localeDir = contentTranslationDir(locale);
  const translatedItems: GeneratedTranslationItem[] = [];
  if (fs.existsSync(localeDir)) {
    for (const entry of fs.readdirSync(localeDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(md|mdx)$/i.test(entry.name)) continue;
      const slug = entry.name.replace(/\.(md|mdx)$/i, '');
      if (!publicSlugSet.has(slug)) continue;
      const raw = fs.readFileSync(path.join(localeDir, entry.name), 'utf8');
      const { data, content } = matter(raw);
      const meta = extractTranslationMeta((data ?? {}) as Record<string, unknown>, slug);
      const body = normalizeLegacyBody(content);
      const translatedItem: GeneratedTranslationItem = {
        slug,
        locale,
        title: meta.title,
        summary: meta.summary || extractSummaryFromRaw(raw),
        body,
        updated: meta.updated,
        sourceHash: meta.sourceHash,
      };
      translatedItems.push(translatedItem);
      const perSlug = translationsBySlug.get(slug) ?? {};
      perSlug[locale] = translatedItem;
      translationsBySlug.set(slug, perSlug);
    }
  }
  translatedItems.sort((a, b) => a.slug.localeCompare(b.slug));
  const outPath = contentTranslationsJsonPath(locale);
  const wrote = writeJsonIfChanged(
    outPath,
    { locale, generatedAt, items: translatedItems },
    (value) => (value as { items?: unknown }).items,
  );
  if (wrote) {
    console.log(`wrote ${translatedItems.length} ${locale} translations -> ${outPath}`);
  } else {
    console.log(`${locale} translations unchanged (${translatedItems.length} items); keep existing bundle`);
  }
}

// ---- 按 slug 预渲染文章分片（apps/web/src/generated/posts/<slug>.json）与版本分片 ----
const titlesBySlug = new Map(docs.map((doc) => [doc.slug, doc.title]));
const renderMarkdown = createMarkdownRenderer(publicSlugSet, titlesBySlug);
const browseDocs = getBrowseItems(docs);
fs.mkdirSync(webGeneratedPostsDir, { recursive: true });
const prunedPostShards = pruneStaleJsonShards(webGeneratedPostsDir, publicSlugSet);
let updatedPostShards = 0;

for (const doc of docs) {
  const neighbors = getSeriesNeighbors(browseDocs, doc.slug);
  const excludeSlugs = new Set(
    [neighbors.prev?.slug, neighbors.next?.slug].filter((s): s is string => Boolean(s)),
  );
  const backlinks = extractContextualBacklinks(browseDocs, doc.slug, { excludeSlugs });
  const outgoingSlugs = extractOutgoingSlugs(browseDocs, doc.slug, { excludeSlugs });
  const zhOutline = buildArticleOutline(demoteBodyHeadings(renderMarkdown(doc.body, DEFAULT_LOCALE)));
  const locales: Record<string, { html: string; toc: TocItem[] }> = {};
  const trByLocale = translationsBySlug.get(doc.slug);
  if (trByLocale) {
    for (const secLocale of SECONDARY_LOCALES) {
      const tr = trByLocale[secLocale];
      if (!tr) continue;
      const locOutline = buildArticleOutline(demoteBodyHeadings(renderMarkdown(tr.body, secLocale)));
      locales[secLocale] = { html: locOutline.html, toc: locOutline.toc };
    }
  }
  const shard: PrecomputedPostShard = {
    slug: doc.slug,
    html: zhOutline.html,
    toc: zhOutline.toc,
    backlinks,
    outgoingSlugs,
    ...(Object.keys(locales).length > 0 ? { locales } : {}),
  };
  if (writeJsonIfChanged(postShardJsonPath(doc.slug), shard, (value) => value)) {
    updatedPostShards += 1;
  }
}
console.log(
  `post shards: ${docs.length} slugs (${updatedPostShards} updated, ${prunedPostShards} pruned)`,
);

writeArticleVersionShards(versionsProjection, (md) => renderMarkdown(md, DEFAULT_LOCALE));

const gitCommit = readRepoHeadCommit();
const commitAt = readRepoHeadCommitTimestamp();
const recentCommits = readRepoRecentCommits(8);
const rawManifest = publicManifest(docs, (text) => createHash('sha256').update(text).digest('hex'));
const manifest = {
  ...rawManifest,
  gitCommit,
};
fs.writeFileSync(path.join(webGeneratedDir, 'public-manifest.json'), JSON.stringify(manifest));
// Serve the exact manifest from the deployed web build so snapshot import can verify provenance.
fs.writeFileSync(path.join(repoRoot, 'public/public-manifest.json'), JSON.stringify(manifest));
writeJsonIfChanged(
  buildMetaJsonPath,
  { gitCommit, commitAt, generatedAt, recentCommits },
  (value) => {
    const v = value as { gitCommit?: unknown; commitAt?: unknown; recentCommits?: unknown };
    return { gitCommit: v.gitCommit, commitAt: v.commitAt, recentCommits: v.recentCommits };
  },
);
console.log(`wrote public manifest ${manifest.items.length} items (commit: ${gitCommit ?? 'unknown'})`);

// ---- 知识图谱产物（PRD-KNOWLEDGE-GRAPH §5）----
const createdDates = loadContentCreatedDates();
const attachmentFiles = fs.existsSync(contentLogDir)
  ? fs
      .readdirSync(contentLogDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !/\.(md|mdx)$/i.test(entry.name) && !entry.name.startsWith('.'))
      .map((entry) => path.relative(repoRoot, path.join(contentLogDir, entry.name)))
  : [];

const graph = buildKnowledgeGraph({
  items: docs.map((doc) => ({
    ...doc,
    created: createdDates.get(`${doc.slug}.md`) ?? createdDates.get(`${doc.slug}.mdx`) ?? '',
  })),
  attachments: attachmentFiles,
  browsePath: GRAPH_DEFAULT_BROWSE_PATH,
  now: new Date().toISOString(),
});

const graphWritten = writeJsonIfChanged(
  graphJsonPath,
  graph,
  (value) => {
    const existing = value as { nodes?: unknown; edges?: unknown };
    return { nodes: existing.nodes, edges: existing.edges };
  },
);
if (graphWritten) {
  const counts = graph.nodes.reduce<Record<string, number>>((acc, node) => {
    acc[node.kind] = (acc[node.kind] ?? 0) + 1;
    return acc;
  }, {});
  console.log(
    `wrote graph → ${graphJsonPath} (${Object.entries(counts)
      .map(([kind, total]) => `${kind} ${total}`)
      .join(' / ')}; ${graph.edges.length} edges)`,
  );
} else {
  console.log(
    `graph unchanged (${graph.nodes.length} nodes / ${graph.edges.length} edges); keep existing graph.json`,
  );
}
