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
  buildKnowledgeGraph,
  comparePostsByActivityDesc,
  extractSummaryFromRaw,
  extractTranslationMeta,
  GRAPH_DEFAULT_BROWSE_PATH,
  normalizeLegacyBody,
  projectPublicContentItem,
  publicManifest,
  SECONDARY_LOCALES,
  toLiveIndexItem,
  type GeneratedContentItem,
  type GeneratedTranslationItem,
} from '@walker/shared';
import { writeArticleVersionsProjection } from './lib/article-versions-projection';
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
  repoRoot,
  webGeneratedDir,
} from './lib/paths';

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
      translatedItems.push({
        slug,
        locale,
        title: meta.title,
        summary: meta.summary || extractSummaryFromRaw(raw),
        body,
        updated: meta.updated,
        sourceHash: meta.sourceHash,
      });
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
