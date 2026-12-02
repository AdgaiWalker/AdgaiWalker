/**
 * verify-geo — 验证构建产物的 GEO/SEO 不变量，阻止 HTML 伪 sitemap 等回归。
 */
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_SUMMARY_PLACEHOLDER } from '../packages/shared/src/content';
import { comparePostsByActivityDesc } from '../packages/shared/src/post-chrono';
import { auditSeriesContinuity } from '../packages/shared/src/series';
import type { GeneratedContent } from './lib/content-model';
import { getBrowseItems } from './lib/content-model';
import { contentJsonPath, webDistDir, webGeneratedDir } from './lib/paths';
import { absoluteUrl, INDEXABLE_STATIC_ROUTES, SPA_SHELL_ROUTES } from './lib/site';
import { HOMEPAGE_HEADLINE } from './lib/prerender-pages';

function fail(message: string): never {
  throw new Error(`GEO verification failed: ${message}`);
}

function read(relativePath: string): string {
  const filePath = path.join(webDistDir, relativePath);
  if (!fs.existsSync(filePath)) fail(`missing ${relativePath}`);
  return fs.readFileSync(filePath, 'utf8');
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message);
}

function extractJsonLd(html: string, label: string): unknown {
  const match = html.match(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  assert(match, `${label} has no JSON-LD`);
  try {
    return JSON.parse(match[1]);
  } catch (error) {
    fail(`${label} JSON-LD is invalid: ${(error as Error).message}`);
  }
}

const content = JSON.parse(
  fs.readFileSync(contentJsonPath, 'utf8'),
) as GeneratedContent;
const allItems = content.items ?? [];
const browseItems = getBrowseItems(allItems);
const readableItems = browseItems.filter((item) => item.aiUsePolicy.readable);

assert(browseItems.length > 0, 'no browse content was generated');
assert(
  new Set(browseItems.map((item) => item.slug)).size === browseItems.length,
  'duplicate public slugs',
);

const seriesIssues = auditSeriesContinuity(browseItems);
assert(
  seriesIssues.length === 0,
  `series continuity issues: ${seriesIssues
    .map((issue) => `${issue.series} (${issue.reason}: ${issue.slugs.join(', ')})`)
    .join('; ')}`,
);

const expectedOrder = [...browseItems].sort(comparePostsByActivityDesc).map((item) => item.slug);
const actualOrder = browseItems.map((item) => item.slug);
assert(
  JSON.stringify(actualOrder) === JSON.stringify(expectedOrder),
  'browseItems ordering diverges from comparePostsByActivityDesc',
);

const summaries = browseItems.map((item) => item.summary.trim());
assert(
  new Set(summaries).size === summaries.length,
  'duplicate public summaries',
);
assert(
  !summaries.includes(PUBLIC_SUMMARY_PLACEHOLDER),
  'placeholder summary leaked into public content',
);

for (const item of browseItems) {
  assert(item.summary.trim(), `${item.slug} has no summary`);
  assert(item.aiUsePolicy.level, `${item.slug} has no AI use policy level`);
  assert(!Number.isNaN(new Date(item.date).getTime()), `${item.slug} has invalid date`);
  assert(
    !Number.isNaN(new Date(item.updated || item.date).getTime()),
    `${item.slug} has invalid updated date`,
  );
}

for (const route of INDEXABLE_STATIC_ROUTES) {
  const relativePath =
    route === '/' ? 'index.html' : path.join(route.replace(/^\//, ''), 'index.html');
  const html = read(relativePath);
  const label = relativePath;
  const canonical = absoluteUrl(route);
  assert(html.includes(`rel="canonical" href="${canonical}"`), `${label} canonical mismatch`);
  assert(html.includes('name="robots" content="index, follow"'), `${label} is not indexable`);
  assert(html.includes('property="og:title"'), `${label} has no Open Graph title`);
  assert(html.includes('name="twitter:card"'), `${label} has no Twitter card`);
  assert(/<script type="module"[^>]+src="\/assets\//.test(html), `${label} lost Vite JS`);
  assert(/<link rel="stylesheet"[^>]+href="\/assets\//.test(html), `${label} lost Vite CSS`);
  extractJsonLd(html, label);
}

for (const route of SPA_SHELL_ROUTES) {
  const relativePath = path.join(route.pathname.replace(/^\//, ''), 'index.html');
  const html = read(relativePath);
  const canonical = absoluteUrl(route.pathname);
  assert(
    html.includes(`rel="canonical" href="${canonical}"`),
    `${route.pathname} leaked another page's canonical`,
  );
  assert(
    html.includes('name="robots" content="noindex, follow"'),
    `${route.pathname} is missing noindex`,
  );
  assert(html.includes(`<title>${route.title}</title>`), `${route.pathname} title mismatch`);
  assert(
    !html.includes(HOMEPAGE_HEADLINE),
    `${route.pathname} still serves homepage first paint`,
  );
  extractJsonLd(html, route.pathname);
}

for (const item of browseItems) {
  const relativeDir = path.join('posts', encodeURIComponent(item.slug));
  const html = read(path.join(relativeDir, 'index.html'));
  const canonical = absoluteUrl(`/posts/${encodeURIComponent(item.slug)}`);
  assert(html.includes('<article>'), `${item.slug} has no article element`);
  assert(html.includes('<h1>'), `${item.slug} has no h1`);
  assert(html.includes('class="prose-md"'), `${item.slug} has no semantic body`);
  assert(html.includes(`rel="canonical" href="${canonical}"`), `${item.slug} canonical mismatch`);
  assert(
    !/\[\[[^\]]+\]\]/.test(html),
    `${item.slug} still has unresolved wiki links`,
  );
  assert(!html.includes('<pre class="body">'), `${item.slug} still uses raw Markdown pre`);
  assert(!html.includes('entry-hint.js'), `${item.slug} references removed entry-hint.js`);
  assert(!/\s(?:href|src)="javascript:/i.test(html), `${item.slug} contains unsafe URL`);
  assert(/<script type="module"[^>]+src="\/assets\//.test(html), `${item.slug} lost Vite JS`);
  assert(/<link rel="stylesheet"[^>]+href="\/assets\//.test(html), `${item.slug} lost Vite CSS`);

  const schema = extractJsonLd(html, item.slug) as {
    '@graph'?: Array<{ '@type'?: string }>;
  };
  assert(
    schema['@graph']?.some((node) => node['@type'] === 'BlogPosting'),
    `${item.slug} JSON-LD has no BlogPosting`,
  );

  const markdownPath = path.join(relativeDir, 'index.md');
  if (item.aiUsePolicy.readable) {
    const markdown = read(markdownPath);
    assert(markdown.includes(`Canonical: ${canonical}`), `${item.slug} Markdown canonical mismatch`);
    assert(html.includes('type="text/markdown"'), `${item.slug} has no Markdown alternate`);
  } else {
    assert(!fs.existsSync(path.join(webDistDir, markdownPath)), `${item.slug} leaked Markdown alternate`);
    assert(!html.includes('type="text/markdown"'), `${item.slug} advertises forbidden Markdown`);
  }
}

const sitemap = read('sitemap.xml');
assert(sitemap.startsWith('<?xml'), 'sitemap is not XML');
assert(sitemap.includes('<urlset'), 'sitemap has no urlset');
assert(!/<html/i.test(sitemap), 'sitemap is an HTML shell');
const sitemapLocs = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(
  (match) => match[1],
);
const expectedLocs = [
  ...INDEXABLE_STATIC_ROUTES.map(absoluteUrl),
  ...browseItems.map((item) =>
    absoluteUrl(`/posts/${encodeURIComponent(item.slug)}`),
  ),
];
assert(
  JSON.stringify(sitemapLocs) === JSON.stringify(expectedLocs),
  'sitemap routes diverge from public static pages',
);

const rss = read('rss.xml');
assert(rss.startsWith('<?xml'), 'RSS is not XML');
assert(!/<html/i.test(rss), 'RSS is an HTML shell');
assert(
  (rss.match(/<item>/g) ?? []).length === browseItems.length,
  'RSS item count diverges from browse content',
);

const jsonFeed = JSON.parse(read('feed.json')) as { items?: Array<{ id: string }> };
assert(
  jsonFeed.items?.length === browseItems.length,
  'JSON Feed item count diverges from browse content',
);

const llms = read('llms.txt');
const llmsFull = read('llms-full.txt');
assert(!/<html/i.test(llms), 'llms.txt is an HTML shell');
assert(!/<html/i.test(llmsFull), 'llms-full.txt is an HTML shell');
for (const item of readableItems) {
  assert(
    llms.includes(absoluteUrl(`/posts/${encodeURIComponent(item.slug)}/index.md`)),
    `llms.txt omits ${item.slug}`,
  );
  assert(
    llmsFull.includes(`\n# ${item.title}\n`),
    `llms-full.txt omits ${item.slug}`,
  );
}
for (const item of allItems.filter((entry) => !browseItems.includes(entry))) {
  assert(
    !llms.includes(`/posts/${encodeURIComponent(item.slug)}/index.md`),
    `llms.txt leaks non-browse content ${item.slug}`,
  );
}

const robots = read('robots.txt');
assert(
  robots.includes(`Sitemap: ${absoluteUrl('/sitemap.xml')}`),
  'robots.txt points at the wrong sitemap',
);

// 不变量 I1：public-manifest.json 每一条都必须有对应静态页面且 content-hash 逐字节匹配
const manifest = JSON.parse(read('public-manifest.json')) as {
  items?: Array<{ slug: string; hash: string }>;
};
assert(Array.isArray(manifest.items) && manifest.items.length > 0, 'public-manifest.json is empty');
for (const entry of manifest.items) {
  const html = read(path.join('posts', encodeURIComponent(entry.slug), 'index.html'));
  const observedHash = html.match(/<meta\s+name="content-hash"\s+content="([^"]+)"/i)?.[1] ?? null;
  assert(
    observedHash === entry.hash,
    `${entry.slug} HTML content-hash (${observedHash ?? 'none'}) diverges from manifest (${entry.hash})`,
  );
}

// 文章版本基线与归档静态页门禁：
// (a) 每篇 browseItem 至少有 1 个版本；
// (b) article-versions.json 中每个 slug（含已下架文章）均已生成 history 与全部 v/N 静态 HTML 且无裸 [[...]]。
const articleVersionsPath = path.join(webGeneratedDir, 'article-versions.json');
assert(fs.existsSync(articleVersionsPath), 'missing article-versions.json');
const articleVersionsData = JSON.parse(fs.readFileSync(articleVersionsPath, 'utf8')) as {
  articles?: Record<string, Array<{ version: number }>>;
};
const versionArticles = articleVersionsData.articles ?? {};
for (const item of browseItems) {
  const versions = versionArticles[item.slug] ?? [];
  assert(
    versions.length >= 1,
    `${item.slug} has no published article version in article-versions.json`,
  );
}
let totalVersionPages = 0;
for (const [slug, versions] of Object.entries(versionArticles)) {
  assert(versions.length > 0, `${slug} has empty version list in article-versions.json`);
  const baseDir = path.join('posts', encodeURIComponent(slug));
  const historyHtml = read(path.join(baseDir, 'history', 'index.html'));
  assert(historyHtml.includes('<header>'), `${slug}/history missing header`);
  assert(!/\[\[[^\]]+\]\]/.test(historyHtml), `${slug}/history still has unresolved wiki links`);
  for (const v of versions) {
    const versionHtml = read(path.join(baseDir, 'v', String(v.version), 'index.html'));
    assert(versionHtml.includes('<article>'), `${slug}/v/${v.version} missing article element`);
    assert(
      !/\[\[[^\]]+\]\]/.test(versionHtml),
      `${slug}/v/${v.version} still has unresolved wiki links`,
    );
    totalVersionPages += 1;
  }
}

console.log(
  `GEO & I1 verified: ${manifest.items.length} manifest HTML pages (${browseItems.length} indexable), ${readableItems.length} Markdown alternates, ${Object.keys(versionArticles).length} versioned articles (${totalVersionPages} snapshots), sitemap + RSS + JSON Feed + JSON-LD`,
);
