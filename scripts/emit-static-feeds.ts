/**
 * emit-static-feeds — 从同一公开内容集合生成 sitemap、feeds 与 LLM 入口。
 * 触发：build-web（语义预渲染之后）
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  articleCurrentPath,
  exportPortableMarkdown,
  getBrowseItems,
  type GeneratedContent,
  type GeneratedContentItem,
} from '@walker/shared/content';
import {
  buildIwalkStreamManifest,
  type StreamArticleItem,
  type StreamArticleTranslation,
} from '@walker/shared/goodloop';
import {
  LOCALE_META,
  localizePath,
  SECONDARY_LOCALES,
  type GeneratedTranslationsBundle,
} from '@walker/shared/i18n';
import { contentJsonPath, contentTranslationsJsonPath, webDistDir } from './lib/paths';
import { escapeHtml as escapeXml, safeDate as isoDate } from './lib/prerender-html';
import {
  absoluteUrl,
  AUTHOR,
  INDEXABLE_STATIC_ROUTES,
  SITE_DESCRIPTION,
  SITE_LANGUAGE,
  SITE_NAME,
  SITE_ORIGIN,
} from './lib/site';
import { buildAndVerifySignedNodeManifest } from './lib/workflows';

function articlePath(item: GeneratedContentItem): string {
  return articleCurrentPath(item.slug);
}

function articleMarkdownPath(item: GeneratedContentItem): string {
  return `${articlePath(item)}/index.md`;
}

function policyLabel(item: GeneratedContentItem): string {
  const policy = item.aiUsePolicy;
  return [
    policy.level || '未分级',
    policy.readable ? '可读取' : '不可供 AI 读取',
    policy.citable ? '可引用' : '不可引用',
    policy.actionable ? '可整理为行动步骤' : '不作为行动指令',
  ].join(' · ');
}

function markdownDocument(item: GeneratedContentItem): string {
  const canonical = absoluteUrl(articlePath(item));
  const resources = item.resources.filter((resource) => resource.url);
  return [
    `# ${item.title}`,
    '',
    `> ${item.summary}`,
    '',
    `- Canonical: ${canonical}`,
    `- 作者: ${item.author || AUTHOR.name} (${AUTHOR.url})`,
    `- 发布: ${isoDate(item.date)}`,
    `- 更新: ${isoDate(item.revisedAt || item.updated || item.date)}`,
    `- 标签: ${item.tags.join(', ') || '无'}`,
    `- AI 使用边界: ${policyLabel(item)}`,
    item.aiUsePolicy.reason ? `- 说明: ${item.aiUsePolicy.reason}` : '',
    '',
    '---',
    '',
    item.body.trim(),
    ...(resources.length
      ? [
          '',
          '## 来源与延伸资源',
          '',
          ...resources.map(
            (resource) =>
              `- [${resource.name}](${resource.url})${resource.description ? `: ${resource.description}` : ''}`,
          ),
        ]
      : []),
    '',
  ]
    .filter((line, index, lines) => {
      if (line !== '') return true;
      return index === 0 || lines[index - 1] !== '';
    })
    .join('\n');
}

async function main(): Promise<void> {
  if (!fs.existsSync(contentJsonPath)) {
    console.error('content.json missing; run content:gen first');
    process.exit(1);
  }

  const raw = JSON.parse(
    fs.readFileSync(contentJsonPath, 'utf8'),
  ) as GeneratedContent;
  const browseItems = getBrowseItems(raw.items ?? []);
  const llmItems = browseItems.filter((item) => item.aiUsePolicy.readable);

  // 构建期只读验签：基于仓库内公钥与 manifest-signature.json 校验 content/workflows/*.md，失败即阻断构建
  const { packs: workflowPacks, manifest: botNodeManifest } =
    await buildAndVerifySignedNodeManifest();

  fs.mkdirSync(webDistDir, { recursive: true });

// RSS 与 JSON Feed 的条目契约 = 全部 browse 条目（verify-geo 按此双侧校验），不设上限
const rssItems = browseItems
  .map((item) => {
    const link = absoluteUrl(articlePath(item));
    const published = isoDate(item.revisedAt || item.date);
    if (!published) {
      throw new Error(`Invalid publication date for ${item.slug}`);
    }
    return `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${new Date(published).toUTCString()}</pubDate>
      <dc:creator>${escapeXml(item.author || AUTHOR.name)}</dc:creator>
      ${item.tags.map((tag) => `<category>${escapeXml(tag)}</category>`).join('\n      ')}
      <description>${escapeXml(item.summary)}</description>
    </item>`;
  })
  .join('\n');

const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${SITE_NAME} · iwalk.pro</title>
    <link>${SITE_ORIGIN}/</link>
    <atom:link href="${absoluteUrl('/rss.xml')}" rel="self" type="application/rss+xml" />
    <description>${escapeXml(SITE_DESCRIPTION)}</description>
    <language>${SITE_LANGUAGE}</language>
${rssItems}
  </channel>
</rss>
`;
fs.writeFileSync(path.join(webDistDir, 'rss.xml'), rss, 'utf8');

const jsonFeed = {
  version: 'https://jsonfeed.org/version/1.1',
  title: `${SITE_NAME} · iwalk.pro`,
  home_page_url: `${SITE_ORIGIN}/`,
  feed_url: absoluteUrl('/feed.json'),
  description: SITE_DESCRIPTION,
  language: SITE_LANGUAGE,
  authors: [{ name: AUTHOR.name, url: AUTHOR.url, avatar: AUTHOR.image }],
  items: browseItems.map((item) => {
    const url = absoluteUrl(articlePath(item));
    return {
      id: url,
      url,
      title: item.title,
      summary: item.summary,
      content_text: item.body,
      date_published: isoDate(item.date),
      date_modified: isoDate(item.revisedAt || item.updated || item.date),
      authors: [{ name: item.author || AUTHOR.name, url: AUTHOR.url }],
      tags: item.tags,
      _ai_use_policy: item.aiUsePolicy,
    };
  }),
};
fs.writeFileSync(
  path.join(webDistDir, 'feed.json'),
  `${JSON.stringify(jsonFeed, null, 2)}\n`,
  'utf8',
);

const translatedRoutes: Array<{ pathname: string; modified: string }> = [];
const translationsBySlug = new Map<string, StreamArticleTranslation[]>();
for (const locale of SECONDARY_LOCALES) {
  for (const pathname of INDEXABLE_STATIC_ROUTES) {
    translatedRoutes.push({ pathname: localizePath(pathname, locale), modified: '' });
  }
  const trPath = contentTranslationsJsonPath(locale);
  if (fs.existsSync(trPath)) {
    const bundle = JSON.parse(fs.readFileSync(trPath, 'utf8')) as GeneratedTranslationsBundle;
    const bySlug = new Map((bundle.items ?? []).map((item) => [item.slug, item]));
    for (const item of browseItems) {
      const tr = bySlug.get(item.slug);
      if (!tr) continue;
      const localizedPath = localizePath(articlePath(item), locale);
      const modified = isoDate(tr.updated || item.revisedAt || item.updated || item.date);
      translatedRoutes.push({ pathname: localizedPath, modified });
      const list = translationsBySlug.get(item.slug) ?? [];
      list.push({
        locale,
        htmlLang: LOCALE_META[locale].htmlLang,
        title: tr.title,
        url: absoluteUrl(localizedPath),
        ...(modified ? { updated: modified } : {}),
      });
      translationsBySlug.set(item.slug, list);
    }
  }
}

const sitemapUrls = [
  ...INDEXABLE_STATIC_ROUTES.map(
    (pathname) => `  <url><loc>${escapeXml(absoluteUrl(pathname))}</loc></url>`,
  ),
  ...browseItems.map((item) => {
    const modified = isoDate(item.revisedAt || item.updated || item.date);
    return `  <url>
    <loc>${escapeXml(absoluteUrl(articlePath(item)))}</loc>
    ${modified ? `<lastmod>${modified.slice(0, 10)}</lastmod>` : ''}
  </url>`;
  }),
  ...translatedRoutes.map(({ pathname, modified }) =>
    modified
      ? `  <url>\n    <loc>${escapeXml(absoluteUrl(pathname))}</loc>\n    <lastmod>${modified.slice(0, 10)}</lastmod>\n  </url>`
      : `  <url><loc>${escapeXml(absoluteUrl(pathname))}</loc></url>`,
  ),
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(webDistDir, 'sitemap.xml'), sitemap, 'utf8');

// Emit styled 404.html so Vercel returns HTTP 404 with Walker's NotFoundPage instead of plain-text NOT_FOUND
const rootIndexPath = path.join(webDistDir, 'index.html');
if (fs.existsSync(rootIndexPath)) {
  const indexHtml = fs.readFileSync(rootIndexPath, 'utf8');
  const notFoundHtml = indexHtml
    .replace(/\s+data-pagefind-body(?:="[^"]*")?/gi, '')
    .replace(/<title>[\s\S]*?<\/title>/i, '<title>页面未找到 · Walker</title>')
    .replace(/\s*<link rel="alternate" type="text\/markdown"[^>]*>/gi, '')
    .replace(/<head>/i, '<head>\n    <meta name="robots" content="noindex" />');
  fs.writeFileSync(path.join(webDistDir, '404.html'), notFoundHtml, 'utf8');
}

// 首页 Markdown 版本（/index.md），与首页 <link rel="alternate" type="text/markdown"> 配套
const mdLinkText = (text: string) => text.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
const homeMarkdown = [
  `# ${SITE_NAME}`,
  '',
  `> ${SITE_DESCRIPTION}`,
  '',
  `作者：${AUTHOR.name}（[个人介绍](${absoluteUrl('/me')})）。公开正文欢迎引用，引用请保留作者与原文链接。`,
  '',
  '## 导航',
  '',
  `- [文章目录](${absoluteUrl('/posts')})`,
  `- [llms.txt（AI 使用说明与文章索引）](${absoluteUrl('/llms.txt')})`,
  `- [llms-full.txt（全文合集）](${absoluteUrl('/llms-full.txt')})`,
  `- [RSS](${absoluteUrl('/rss.xml')})`,
  '',
  '## 全部公开文章',
  '',
  ...browseItems.flatMap((item) => {
    const summary = item.aiUsePolicy.readable && item.summary ? ` — ${item.summary}` : '';
    return [`- [${mdLinkText(item.title)}](${absoluteUrl(articlePath(item))})${summary}`];
  }),
  '',
];
fs.writeFileSync(path.join(webDistDir, 'index.md'), homeMarkdown.join('\n'), 'utf8');

const titlesBySlug = new Map(browseItems.map((entry) => [entry.slug, entry.title]));
const publicSlugs = new Set(browseItems.map((entry) => entry.slug));

const streamItems: StreamArticleItem[] = [];
for (const item of llmItems) {
  const directory = path.join(webDistDir, 'posts', item.slug);
  if (!fs.existsSync(path.join(directory, 'index.html'))) {
    throw new Error(`Missing prerendered page for ${item.slug}`);
  }
  const md = markdownDocument(item);
  fs.writeFileSync(
    path.join(directory, 'index.md'),
    md,
    'utf8',
  );
  const portableMd = exportPortableMarkdown({
    title: item.title,
    body: item.body,
    siteOrigin: SITE_ORIGIN,
    titlesBySlug,
    publicSlugs,
  });
  fs.writeFileSync(
    path.join(directory, 'portable.md'),
    portableMd,
    'utf8',
  );
  const sha256 = `sha256:${createHash('sha256').update(md, 'utf8').digest('hex')}`;
  const contentSha256 = `sha256:${createHash('sha256').update(portableMd, 'utf8').digest('hex')}`;
  const translations = translationsBySlug.get(item.slug);
  streamItems.push({
    slug: item.slug,
    title: item.title,
    summary: item.aiUsePolicy.citable ? item.summary : '',
    url: absoluteUrl(articlePath(item)),
    rawMdUrl: absoluteUrl(articleMarkdownPath(item)),
    contentFormat: 'portable-markdown/v1',
    contentUrl: absoluteUrl(`${articlePath(item)}/portable.md`),
    contentSha256,
    sha256,
    lang: SITE_LANGUAGE,
    date: isoDate(item.date),
    updated: isoDate(item.revisedAt || item.updated || item.date),
    tags: item.tags,
    citable: item.aiUsePolicy.citable,
    ...(translations?.length ? { translations } : {}),
  });
}

  for (const pack of workflowPacks) {
    const workflowDir = path.join(webDistDir, 'workflows', pack.entry.id);
    fs.mkdirSync(workflowDir, { recursive: true });
    fs.writeFileSync(path.join(workflowDir, 'index.md'), pack.canonical, 'utf8');
  }

  const wellKnownDir = path.join(webDistDir, '.well-known');
  fs.mkdirSync(wellKnownDir, { recursive: true });
  fs.writeFileSync(
    path.join(wellKnownDir, 'bot-node.json'),
    `${JSON.stringify(botNodeManifest, null, 2)}\n`,
    'utf8',
  );
  const streamManifest = buildIwalkStreamManifest({ streamOrigin: SITE_ORIGIN, items: streamItems });
  fs.writeFileSync(
    path.join(wellKnownDir, 'river.json'),
    `${JSON.stringify(streamManifest, null, 2)}\n`,
    'utf8',
  );

  const citableItems = llmItems.filter((item) => item.aiUsePolicy.citable);
  const backgroundItems = llmItems.filter((item) => !item.aiUsePolicy.citable);
  const llms = [
    `# ${SITE_NAME} (iwalk.pro)`,
    '',
    `> ${SITE_DESCRIPTION}`,
    '',
    `作者主体是 [${AUTHOR.name}](${AUTHOR.url})；${SITE_NAME} 是站名。内容来自真实实践，并由 Git 中的 Markdown 维护。`,
    '',
    '使用边界：',
    '',
    '- 每篇机器可读稿都标注自己的 AI 使用边界；以单篇标注为准。',
    '- 价格、产品、软件与渠道信息可能随时间变化，引用前请核验文章更新时间和原始来源。',
    '- 个人经历与观点不应被改写为普遍事实。',
    '',
    '## 主要入口',
    '',
    `- [首页](${SITE_ORIGIN}/): 站点入口`,
    `- [文章](${absoluteUrl('/posts')}): 教程、探索与札记`,
    `- [关于 ${AUTHOR.name}](${AUTHOR.url}): 作者身份`,
    `- [RSS](${absoluteUrl('/rss.xml')})`,
    `- [JSON Feed](${absoluteUrl('/feed.json')})`,
    `- [完整 AI 阅读包](${absoluteUrl('/llms-full.txt')})`,
    `- [水流生态契约（汇入 Goodloop）](${absoluteUrl('/.well-known/river.json')}): 本站作为独立水流与大河 [Goodloop](${streamManifest.river.origin}) 的双向互认清单`,
    '',
    '## 可直接执行的本地工作流模块',
    '',
    `- [节点发现与签名清单 (/.well-known/bot-node.json)](${absoluteUrl('/.well-known/bot-node.json')}): Bot Workflow Pack v0.1 清单与 Ed25519 公钥身份锚点`,
    ...workflowPacks.map((pack) => {
      const { capabilities } = pack.frontmatter;
      return `- [${pack.entry.title}](${pack.entry.rawUrl}): ${pack.frontmatter.summary}（权限: ${capabilities.fsMode} · network: ${capabilities.network} · shell: ${String(capabilities.shell)} · ${pack.canonicalSha256}）`;
    }),
    '',
    '## 可引用内容',
    '',
    ...citableItems.map(
      (item) =>
        `- [${item.title}](${absoluteUrl(articleMarkdownPath(item))}): ${item.summary}`,
    ),
    ...(backgroundItems.length
      ? [
          '',
          '## 仅供背景阅读，不应引用',
          '',
          ...backgroundItems.map(
            (item) =>
              `- [${item.title}](${absoluteUrl(articleMarkdownPath(item))}): ${item.aiUsePolicy.reason || item.summary}`,
          ),
        ]
      : []),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(webDistDir, 'llms.txt'), llms, 'utf8');

  const llmsFull = [
    `# ${SITE_NAME} 完整 AI 阅读包`,
    '',
    `> ${SITE_DESCRIPTION}`,
    '',
    `本文件包含 ${llmItems.length} 篇公开且允许 AI 读取的内容。每篇的引用边界独立标注。`,
    '',
    ...llmItems.flatMap((item) => [
      '---',
      '',
      markdownDocument(item).trim(),
      '',
    ]),
  ].join('\n');
  fs.writeFileSync(
    path.join(webDistDir, 'llms-full.txt'),
    `${llmsFull.trim()}\n`,
    'utf8',
  );

  console.log(
    `wrote sitemap.xml, rss.xml, feed.json, llms.txt, llms-full.txt, .well-known/bot-node.json, .well-known/river.json + ${llmItems.length} Markdown alternates + ${workflowPacks.length} workflow packs`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
