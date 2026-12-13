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
  asDateString,
  buildKnowledgeGraph,
  comparePostsByActivityDesc,
  extractSummaryFromRaw,
  extractTranslationMeta,
  GRAPH_DEFAULT_BROWSE_PATH,
  normalizeLegacyBody,
  publicManifest,
  resolveMilestoneRevisedAt,
  resolveVisibility,
  SECONDARY_LOCALES,
  SITE_AUTHOR,
  type AiUsePolicy,
  type ContentResource,
  type GeneratedContentItem,
  type GeneratedTranslationItem,
} from '@walker/shared';
import { writeArticleVersionsProjection } from './lib/article-versions-projection';
import { loadContentCreatedDates, readRepoHeadCommit } from './lib/git-created';
import { writeJsonIfChanged } from './lib/json-artifact';
import {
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

const HALL_IDS = new Set(['condition', 'kit', 'lab', 'showcase', 'exchange']);

function inferContentHall(input: { hall?: string; type?: string; form?: string; series?: string }): string {
  const explicit = (input.hall ?? '').trim();
  if (HALL_IDS.has(explicit)) return explicit;
  const type = (input.type ?? '').trim();
  const form = (input.form ?? '').trim();
  if (type === 'idea' || type === 'project') return 'showcase';
  if (type === 'learn' || type === 'tool') return 'kit';
  if (form === 'tutorial') return 'condition';
  if (form === 'resource') return 'kit';
  return 'lab';
}

export type ContentItem = GeneratedContentItem;

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x): x is string => typeof x === 'string')
    .map((s) => s.trim())
    .filter(Boolean);
}

function asSeriesOrder(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asAiUsePolicy(value: unknown): AiUsePolicy {
  const policy =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  return {
    level: typeof policy.level === 'string' ? policy.level.trim() : '',
    readable: policy.readable === true,
    citable: policy.citable === true,
    actionable: policy.actionable === true,
    reason: typeof policy.reason === 'string' ? policy.reason.trim() : '',
  };
}

function asResources(value: unknown): ContentResource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const resource = entry as Record<string, unknown>;
    if (typeof resource.name !== 'string' || typeof resource.url !== 'string') {
      return [];
    }
    return [{
      name: resource.name.trim(),
      url: resource.url.trim(),
      type: typeof resource.type === 'string' ? resource.type.trim() : '',
      description:
        typeof resource.description === 'string'
          ? resource.description.trim()
          : '',
    }];
  });
}

/** 旧 Astro/MDX 展示组件降级：实现只有一份，在 packages/shared（构建与 API 版本证明共用）。 */
function firstMarkdownImage(body: string): string {
  const match = body.match(/!\[[^\]]*\]\(([^\s)]+)(?:\s+['"][^)]*['"])?\)/);
  return match?.[1]?.trim() ?? '';
}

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
    const visibility = resolveVisibility(data as Record<string, unknown>);
    if (visibility !== 'public') continue;
    const body = normalizeLegacyBody(content);
    const versions = versionsProjection.articles[slug] ?? [];
    docs.push({
      slug,
      title: typeof data.title === 'string' ? data.title : slug,
      date: asDateString(data.date) || asDateString(data.updated),
      updated: asDateString(data.updated) || asDateString(data.date),
      author:
        typeof data.author === 'string' && data.author.trim()
          ? data.author.trim()
          : SITE_AUTHOR.name,
      type: String(data.type || 'knowledge'),
      form: typeof data.form === 'string' ? data.form.trim() : '',
      domain: typeof data.domain === 'string' ? data.domain.trim() : '',
      intent: typeof data.intent === 'string' ? data.intent.trim() : '',
      valueMode:
        typeof data.valueMode === 'string' ? data.valueMode.trim() : '',
      status: data.status ? String(data.status) : '',
      summary: String(data.summary || data.description || '').trim() || extractSummaryFromRaw(raw),
      body,
      tags: asStringArray(data.tags),
      level: data.level ? String(data.level) : '',
      emoji: data.emoji ? String(data.emoji) : '',
      image:
        typeof data.image === 'string' && data.image.trim()
          ? data.image.trim()
          : firstMarkdownImage(body),
      url: typeof data.url === 'string' ? data.url.trim() : '',
      visibility,
      published: true,
      versionCount: versions.length,
      revisedAt: resolveMilestoneRevisedAt(versions),
      hall: inferContentHall({
        hall: typeof data.hall === 'string' ? data.hall : undefined,
        type: String(data.type || 'knowledge'),
        form: typeof data.form === 'string' ? data.form : undefined,
        series: data.series ? String(data.series).trim() : undefined,
      }),
      series: data.series ? String(data.series).trim() : '',
      seriesOrder: asSeriesOrder(data.seriesOrder),
      related: asStringArray(data.related),
      aiUsePolicy: asAiUsePolicy(data.aiUsePolicy),
      resources: asResources(data.resources),
    });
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

const indexItems = docs.map(({ body, ...meta }) => ({
  ...meta,
  body: '',
  readingMinutes: Math.max(1, Math.ceil(body.replace(/\s+/g, '').length / 400)),
}));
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
const rawManifest = publicManifest(docs, (text) => createHash('sha256').update(text).digest('hex'));
const manifest = {
  ...rawManifest,
  gitCommit,
};
fs.writeFileSync(path.join(webGeneratedDir, 'public-manifest.json'), JSON.stringify(manifest));
// Serve the exact manifest from the deployed web build so snapshot import can verify provenance.
fs.writeFileSync(path.join(repoRoot, 'public/public-manifest.json'), JSON.stringify(manifest));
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
