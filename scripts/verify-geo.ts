/**
 * verify-geo — 验证构建产物的 GEO/SEO 不变量，阻止 HTML 伪 sitemap 等回归。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  auditSeriesContinuity,
  comparePostsByActivityDesc,
  getBrowseItems,
  PUBLIC_SUMMARY_PLACEHOLDER,
  type GeneratedContent,
} from '@walker/shared/content';
import {
  GOODLOOP_RIVER_ORIGIN,
  isValidStreamManifest,
  IWALK_STREAM_ID,
  STREAM_RIVER_CONTRACT_VERSION,
} from '@walker/shared/goodloop';
import {
  LOCALE_META,
  localizePath,
  SECONDARY_LOCALES,
  SUPPORTED_LOCALES,
  type GeneratedTranslationsBundle,
} from '@walker/shared/i18n';
import { extractLocalMediaFiles } from '@walker/shared/media';
import {
  canonicalizeWorkflowMarkdown,
  validateBotNodeManifest,
  validateWorkflowPackParts,
} from '@walker/shared/workflow';
import {
  collectReadablePublicSlugs,
  getHomeWorkSections,
  getProfile,
  STUDIO_SITE_URL,
} from '../apps/web/src/data/profile';
import { contentJsonPath, contentTranslationsJsonPath, repoRoot, webDistDir, webGeneratedDir } from './lib/paths';
import { absoluteUrl, INDEXABLE_STATIC_ROUTES, SITE_ORIGIN, SPA_SHELL_ROUTES } from './lib/site';
import { HOMEPAGE_HEADLINE } from './lib/prerender-pages';
import { buildAndVerifySignedNodeManifest } from './lib/workflows';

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

  for (const mediaFile of extractLocalMediaFiles(item.body)) {
    assert(
      fs.existsSync(path.join(webDistDir, 'uploads', 'media', mediaFile)),
      `${item.slug} references missing local media /uploads/media/${mediaFile}`,
    );
  }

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

const publicReadableSlugs = collectReadablePublicSlugs(browseItems);
for (const locale of SUPPORTED_LOCALES) {
  const meRoute = localizePath('/me', locale);
  const meRel = path.join(meRoute.replace(/^\//, ''), 'index.html');
  const meHtml = read(meRel);
  const homeRoute = localizePath('/', locale);
  const homeRel = homeRoute === '/' ? 'index.html' : path.join(homeRoute.replace(/^\//, ''), 'index.html');
  const homeHtml = read(homeRel);
  const homeWorkSection = homeHtml.match(/<section id="work"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert(homeWorkSection.length > 0, `${homeRel} missing #work section`);
  assert(
    meHtml.includes(`href="${STUDIO_SITE_URL}"`),
    `${meRel} missing studio URL ${STUDIO_SITE_URL}`,
  );
  const rawProfile = getProfile(locale);
  for (const entry of [...rawProfile.work, ...rawProfile.projects]) {
    if (entry.slug && !publicReadableSlugs.has(entry.slug)) {
      const withdrawnHref = localizePath(`/posts/${encodeURIComponent(entry.slug)}`, locale);
      assert(
        !meHtml.includes(`href="${withdrawnHref}"`),
        `${meRel} leaked withdrawn work link ${withdrawnHref}`,
      );
      assert(
        !homeWorkSection.includes(`href="${withdrawnHref}"`),
        `${homeRel} #work leaked withdrawn work link ${withdrawnHref}`,
      );
    }
  }
  const { featured, more } = getHomeWorkSections(locale, { readableSlugs: publicReadableSlugs });
  for (const entry of featured) {
    const href = entry.slug
      ? localizePath(`/posts/${encodeURIComponent(entry.slug)}`, locale)
      : entry.link;
    if (href) {
      assert(
        meHtml.includes(`href="${href}"`),
        `${meRel} missing featured work link for ${entry.id} (${href})`,
      );
      assert(
        homeWorkSection.includes(`href="${href}"`),
        `${homeRel} #work missing featured work link for ${entry.id} (${href})`,
      );
    } else {
      assert(
        meHtml.includes(entry.name),
        `${meRel} missing featured work name for ${entry.id} (${entry.name})`,
      );
    }
  }
  for (const entry of more) {
    if (entry.isPrivate || entry.id === 'xyzidea') continue;
    const href = entry.slug
      ? localizePath(`/posts/${encodeURIComponent(entry.slug)}`, locale)
      : entry.link;
    if (!href) continue;
    assert(
      meHtml.includes(`href="${href}"`),
      `${meRel} missing side work link for ${entry.id} (${href})`,
    );
  }
  assert(!meHtml.includes('dsh-mail'), `${meRel} leaked private project dsh-mail`);
}

const secondarySitemapLocs: string[] = [];
for (const locale of SECONDARY_LOCALES) {
  const htmlLang = LOCALE_META[locale].htmlLang;
  const ogLocale = LOCALE_META[locale].ogLocale;
  for (const route of INDEXABLE_STATIC_ROUTES) {
    const localizedRoute = localizePath(route, locale);
    const relativePath = path.join(localizedRoute.replace(/^\//, ''), 'index.html');
    const html = read(relativePath);
    const canonical = absoluteUrl(localizedRoute);
    assert(html.includes(`<html lang="${htmlLang}">`), `${relativePath} missing lang=${htmlLang}`);
    assert(html.includes(`rel="canonical" href="${canonical}"`), `${relativePath} canonical mismatch`);
    assert(html.includes(`property="og:locale" content="${ogLocale}"`), `${relativePath} og:locale mismatch`);
    assert(html.includes(`hreflang="${htmlLang}"`), `${relativePath} missing hreflang`);
    assert(html.includes('name="robots" content="index, follow"'), `${relativePath} is not indexable`);
    extractJsonLd(html, relativePath);
    secondarySitemapLocs.push(canonical);
  }
  const trPath = contentTranslationsJsonPath(locale);
  const trSlugs = new Set<string>();
  if (fs.existsSync(trPath)) {
    const bundle = JSON.parse(fs.readFileSync(trPath, 'utf8')) as GeneratedTranslationsBundle;
    for (const item of bundle.items ?? []) {
      trSlugs.add(item.slug);
      for (const mediaFile of extractLocalMediaFiles(item.body)) {
        assert(
          fs.existsSync(path.join(webDistDir, 'uploads', 'media', mediaFile)),
          `${locale}/${item.slug} references missing local media /uploads/media/${mediaFile}`,
        );
      }
    }
  }
  for (const item of browseItems) {
    const basePath = `/posts/${encodeURIComponent(item.slug)}`;
    const localizedRoute = localizePath(basePath, locale);
    const relativePath = path.join(localizedRoute.replace(/^\//, ''), 'index.html');
    const html = read(relativePath);
    assert(html.includes(`<html lang="${htmlLang}">`), `${relativePath} missing lang=${htmlLang}`);
    if (trSlugs.has(item.slug)) {
      const canonical = absoluteUrl(localizedRoute);
      assert(html.includes(`rel="canonical" href="${canonical}"`), `${relativePath} translated canonical mismatch`);
      assert(html.includes('name="robots" content="index, follow"'), `${relativePath} translated article not indexable`);
      secondarySitemapLocs.push(canonical);
    } else {
      const zhCanonical = absoluteUrl(basePath);
      assert(html.includes(`rel="canonical" href="${zhCanonical}"`), `${relativePath} fallback canonical must point to primary article`);
      assert(html.includes('name="robots" content="noindex, follow"'), `${relativePath} fallback article must be noindex`);
    }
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
  ...secondarySitemapLocs,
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
  assert(
    html.includes('class="article-follow"') && html.includes('https://x.com/praxiswalker'),
    `${entry.slug} prerendered HTML is missing the server-rendered follow/subscribe CTA`,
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

async function verifyBotWorkflowNode(): Promise<number> {
  // 1) 校验源文件与 manifest-signature.json 的只读 Ed25519 签名一致
  const expected = await buildAndVerifySignedNodeManifest();

  // 2) 校验构建产物 .well-known/bot-node.json 合法、同源且 Ed25519 验签通过
  const botNodeRaw = read('.well-known/bot-node.json');
  assert(!/<html/i.test(botNodeRaw), '.well-known/bot-node.json is an HTML shell');
  const botNodeParsed: unknown = JSON.parse(botNodeRaw);
  const manifestCheck = await validateBotNodeManifest(botNodeParsed, {
    expectedOrigin: SITE_ORIGIN,
    anchoredPublicKey: expected.manifest.identity.publicKey,
  });
  assert(
    manifestCheck.ok,
    `.well-known/bot-node.json invalid: ${
      manifestCheck.ok ? '' : manifestCheck.issues.map((i) => `[${i.code}] ${i.message}`).join('; ')
    }`,
  );
  const botNode = manifestCheck.manifest;
  assert(
    botNode.workflows.length === expected.manifest.workflows.length,
    'emitted bot-node.json workflow count diverges from content/workflows',
  );

  // 3) 校验每个工作流 rawUrl 对应的构建文件存在、通过协议校验且 SHA-256 逐字节一致
  assert(
    llms.includes('## 可直接执行的本地工作流模块'),
    'llms.txt missing "## 可直接执行的本地工作流模块" section',
  );
  assert(
    llms.includes(absoluteUrl('/.well-known/bot-node.json')),
    'llms.txt missing /.well-known/bot-node.json link',
  );

  for (const wf of botNode.workflows) {
    const rawPathname = new URL(wf.rawUrl).pathname.replace(/^\//, '');
    const emittedAbs = path.join(webDistDir, rawPathname);
    assert(fs.existsSync(emittedAbs), `missing workflow artifact ${rawPathname}`);
    const rawBytes = new Uint8Array(fs.readFileSync(emittedAbs));
    const canonicalSource = canonicalizeWorkflowMarkdown(rawBytes);
    const parsed = matter(canonicalSource);
    const packCheck = await validateWorkflowPackParts({
      rawInput: rawBytes,
      frontmatter: (parsed.data ?? {}) as Record<string, unknown>,
      body: parsed.content,
    });
    assert(
      packCheck.ok,
      `emitted workflow ${wf.id} failed pack validation: ${
        packCheck.ok ? '' : packCheck.issues.map((i) => `[${i.code}] ${i.message}`).join('; ')
      }`,
    );
    assert(
      packCheck.canonicalSha256 === wf.canonicalSha256,
      `workflow ${wf.id} SHA-256 mismatch: emitted=${packCheck.canonicalSha256}, manifest=${wf.canonicalSha256}`,
    );
    assert(
      Buffer.from(rawBytes).toString('utf8') === packCheck.canonical,
      `emitted workflow ${wf.id} bytes are not normalized canonical markdown`,
    );
    assert(llms.includes(wf.rawUrl), `llms.txt omits workflow rawUrl ${wf.rawUrl}`);
  }

  // 4) 校验 vercel.json 为 bot-node.json 与 workflows 提供 UTF-8 Content-Type 与 CORS 头
  const vercelConfig = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'),
  ) as {
    headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    redirects?: Array<{ source: string; destination?: string; permanent?: boolean }>;
    rewrites?: Array<{ source: string; destination: string }>;
  };
  const findHeader = (source: string, key: string): string | undefined =>
    vercelConfig.headers
      ?.find((rule) => rule.source === source)
      ?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

  // 4.1) 重定向源匹配的是百分号编码后的 pathname：vercel.json 的 redirects 里出现裸非 ASCII 字符永远不会命中
  //（曾导致 /posts/卡牌桌 等中文旧链接 200 返回首页软 404）。统一要求 redirects 的 source/destination 为 ASCII。
  const redirectRules = vercelConfig.redirects ?? [];
  const nonAsciiRedirect = redirectRules.find(
    (rule) => /[^\x20-\x7E]/.test(rule.source) || /[^\x20-\x7E]/.test(rule.destination ?? ''),
  );
  assert(
    !nonAsciiRedirect,
    `vercel.json redirect contains raw non-ASCII characters (must be percent-encoded): ${nonAsciiRedirect?.source}`,
  );
  const duplicateRedirects = redirectRules
    .map((rule) => rule.source)
    .filter((source, index, all) => all.indexOf(source) !== index);
  assert(
    duplicateRedirects.length === 0,
    `vercel.json has duplicate redirect sources: ${duplicateRedirects.join(', ')}`,
  );
  assert(
    redirectRules.some(
      (rule) => rule.source === '/en/posts/:slug/history' && rule.destination === '/posts/:slug/history',
    ),
    'vercel.json must redirect /en/posts/:slug/history to the canonical zh archive',
  );
  assert(
    redirectRules.some(
      (rule) => rule.source === '/en/posts/:slug/v/:version' && rule.destination === '/posts/:slug/v/:version',
    ),
    'vercel.json must redirect /en/posts/:slug/v/:version to the canonical zh archive',
  );
  assert(
    !(vercelConfig.rewrites ?? []).some((rule) => /^\/en\/posts\/:slug\/(?:history|v\/)/.test(rule.source)),
    'en history/version routes must not be rewritten to the SPA shell (would serve the homepage HTML)',
  );

  assert(
    findHeader('/.well-known/bot-node.json', 'Content-Type') === 'application/json; charset=utf-8',
    'vercel.json missing UTF-8 Content-Type for /.well-known/bot-node.json',
  );
  assert(
    findHeader('/.well-known/bot-node.json', 'Access-Control-Allow-Origin') === '*',
    'vercel.json missing CORS header for /.well-known/bot-node.json',
  );

  // 5) 校验 Stream–River 生态契约 .well-known/river.json（含可拉取 items[] 与 SHA-256 逐字节一致）与 CORS 响应头
  const riverRaw = read('.well-known/river.json');
  assert(!/<html/i.test(riverRaw), '.well-known/river.json is an HTML shell');
  const riverParsed: unknown = JSON.parse(riverRaw);
  assert(isValidStreamManifest(riverParsed), '.well-known/river.json failed isValidStreamManifest');
  assert(
    riverParsed.contract === STREAM_RIVER_CONTRACT_VERSION && riverParsed.role === 'stream',
    '.well-known/river.json contract/role mismatch',
  );
  assert(
    riverParsed.stream.id === IWALK_STREAM_ID && riverParsed.stream.origin === SITE_ORIGIN,
    '.well-known/river.json stream identity mismatch',
  );
  assert(
    riverParsed.river.origin === GOODLOOP_RIVER_ORIGIN,
    '.well-known/river.json river origin mismatch',
  );
  const riverItems = riverParsed.items ?? [];
  assert(
    riverItems.length === readableItems.length,
    `.well-known/river.json items count (${riverItems.length}) diverges from readableItems (${readableItems.length})`,
  );
  const readableSlugSet = new Set(readableItems.map((item) => item.slug));
  for (const entry of riverItems) {
    assert(readableSlugSet.has(entry.slug), `.well-known/river.json leaks non-readable slug ${entry.slug}`);
    const mdRaw = read(path.join('posts', encodeURIComponent(entry.slug), 'index.md'));
    const expectedDigest = `sha256:${createHash('sha256').update(mdRaw, 'utf8').digest('hex')}`;
    assert(
      entry.sha256 === expectedDigest,
      `.well-known/river.json sha256 mismatch for ${entry.slug}`,
    );
    assert(
      entry.contentFormat === 'portable-markdown/v1' && typeof entry.contentUrl === 'string',
      `.well-known/river.json missing portable-markdown/v1 metadata for ${entry.slug}`,
    );
    const portableRaw = read(path.join('posts', encodeURIComponent(entry.slug), 'portable.md'));
    const expectedPortableDigest = `sha256:${createHash('sha256').update(portableRaw, 'utf8').digest('hex')}`;
    assert(
      entry.contentSha256 === expectedPortableDigest,
      `.well-known/river.json contentSha256 mismatch for ${entry.slug}`,
    );
  }
  assert(
    findHeader('/.well-known/river.json', 'Content-Type') === 'application/json; charset=utf-8',
    'vercel.json missing UTF-8 Content-Type for /.well-known/river.json',
  );
  assert(
    findHeader('/.well-known/river.json', 'Access-Control-Allow-Origin') === '*',
    'vercel.json missing CORS header for /.well-known/river.json',
  );
  assert(
    findHeader('/posts/:slug/index.md', 'Access-Control-Allow-Origin') === '*',
    'vercel.json missing CORS header for /posts/:slug/index.md',
  );
  assert(
    findHeader('/posts/:slug/portable.md', 'Access-Control-Allow-Origin') === '*',
    'vercel.json missing CORS header for /posts/:slug/portable.md',
  );
  assert(
    findHeader('/workflows/:slug/index.md', 'Content-Type') === 'text/markdown; charset=utf-8',
    'vercel.json missing UTF-8 Content-Type for /workflows/:slug/index.md',
  );
  assert(
    findHeader('/workflows/:slug/index.md', 'Access-Control-Allow-Origin') === '*',
    'vercel.json missing CORS header for /workflows/:slug/index.md',
  );

  // 4.2) Content-Signal 必须位于 User-agent 分组内并在每个分组重复（RFC 9309 具名组只读本组规则），不能孤悬在组外
  type RobotsGroup = { agents: string[]; signals: string[]; hasRules: boolean };
  const robotsGroups: RobotsGroup[] = [];
  let currentGroup: RobotsGroup | null = null;
  for (const rawLine of robots.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      if (!currentGroup || currentGroup.hasRules) {
        currentGroup = { agents: [value], signals: [], hasRules: false };
        robotsGroups.push(currentGroup);
      } else {
        currentGroup.agents.push(value);
      }
      continue;
    }
    if (field === 'sitemap') {
      currentGroup = null;
      continue;
    }
    assert(currentGroup !== null || field !== 'content-signal', `robots.txt Content-Signal outside a User-agent group: ${value}`);
    if (!currentGroup) continue;
    if (field === 'content-signal') currentGroup.signals.push(value);
    currentGroup.hasRules = true;
  }
  assert(robotsGroups.length > 0, 'robots.txt has no User-agent groups');
  for (const group of robotsGroups) {
    assert(
      group.signals.length > 0,
      `robots.txt group [${group.agents.join(', ')}] is missing Content-Signal inside the group`,
    );
    for (const signal of group.signals) {
      assert(
        /search=(yes|no)(?:,|$)/.test(signal) && /ai-input=(yes|no)(?:,|$)/.test(signal),
        `robots.txt Content-Signal uses non-standard tokens: ${signal}`,
      );
    }
  }

  // 4.3) CSP 安全收口（不限制 script-src 以免破坏内联引导脚本，但禁止插件对象与 base 标签劫持）与首页 Markdown 版本
  const csp = findHeader('/(.*)', 'Content-Security-Policy') ?? '';
  for (const directive of ["frame-ancestors 'self'", "object-src 'none'", "base-uri 'self'"]) {
    assert(csp.includes(directive), `vercel.json CSP missing "${directive}"`);
  }
  assert(
    findHeader('/index.md', 'Content-Type') === 'text/markdown; charset=utf-8',
    'vercel.json missing UTF-8 Content-Type for /index.md',
  );
  assert(
    findHeader('/index.md', 'Access-Control-Allow-Origin') === '*',
    'vercel.json missing CORS header for /index.md',
  );
  const homeMarkdownLink = `<link rel="alternate" type="text/markdown" href="${absoluteUrl('/index.md')}" />`;
  assert(read('index.html').includes(homeMarkdownLink), 'homepage index.html is missing text/markdown alternate link to /index.md');
  assert(!read('404.html').includes(homeMarkdownLink), '404.html must not advertise homepage /index.md as its alternate');
  const homeMd = read('index.md');
  assert(homeMd.startsWith('# ') && homeMd.includes(absoluteUrl('/posts/')), 'dist/index.md homepage markdown is incomplete');

  return botNode.workflows.length;
}

const manifestItemCount = manifest.items.length;

verifyBotWorkflowNode()
  .then((workflowCount) => {
    console.log(
      `GEO & I1 verified: ${manifestItemCount} manifest HTML pages (${browseItems.length} indexable), ${readableItems.length} Markdown alternates, ${workflowCount} signed Bot Workflow Packs, ${Object.keys(versionArticles).length} versioned articles (${totalVersionPages} snapshots), sitemap + RSS + JSON Feed + JSON-LD + bot-node.json`,
    );
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
