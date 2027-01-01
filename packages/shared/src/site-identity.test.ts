import { describe, expect, it } from 'vitest';
import { resolvePageHead as resolvePageHeadFromContent } from './entry-content.js';
import { resolvePageHead as resolvePageHeadFromI18n } from './entry-i18n.js';
import {
  SITE_AUTHOR,
  SITE_DEFAULT_IMAGE,
  SITE_LANGUAGE,
  SITE_ORIGIN,
  SITE_PERSON_ID,
  SITE_ROUTE_METADATA,
  SITE_WEBSITE_ID,
  buildBlogPostingJsonLdGraph,
  buildCollectionJsonLdNode,
  buildCommonJsonLdNodes,
  resolvePageHead,
  resolveSiteAssetUrl,
  siteAbsoluteUrl,
} from './site-identity.js';

describe('site-identity 单一真相源与 JSON-LD 构图', () => {
  it('siteAbsoluteUrl 与 resolveSiteAssetUrl 规范前导斜杠、末尾斜杠与外链', () => {
    expect(siteAbsoluteUrl('/')).toBe(`${SITE_ORIGIN}/`);
    expect(siteAbsoluteUrl('posts/demo/')).toBe(`${SITE_ORIGIN}/posts/demo`);
    expect(siteAbsoluteUrl('/explore')).toBe(`${SITE_ORIGIN}/explore`);
    expect(resolveSiteAssetUrl('')).toBe('');
    expect(resolveSiteAssetUrl('  ')).toBe('');
    expect(resolveSiteAssetUrl('/images/cover.png')).toBe(`${SITE_ORIGIN}/images/cover.png`);
    expect(resolveSiteAssetUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
    expect(SITE_DEFAULT_IMAGE).toBe(`${SITE_ORIGIN}/images/hero-bg.png`);
  });

  it('buildCommonJsonLdNodes 产出同一套 WebSite + Person + WebPage 节点', () => {
    const nodes = buildCommonJsonLdNodes('/about', '关于本站 · Walker', '简介');
    expect(nodes).toHaveLength(3);
    expect(nodes[0]).toMatchObject({ '@type': 'WebSite', '@id': SITE_WEBSITE_ID, inLanguage: SITE_LANGUAGE });
    expect(nodes[1]).toMatchObject({ '@type': 'Person', '@id': SITE_PERSON_ID, name: SITE_AUTHOR.name });
    expect(nodes[2]).toMatchObject({ '@type': 'WebPage', '@id': `${SITE_ORIGIN}/about#webpage`, url: `${SITE_ORIGIN}/about` });
  });

  it('buildCollectionJsonLdNode 与 buildBlogPostingJsonLdGraph 保持完整必填字段', () => {
    const col = buildCollectionJsonLdNode({
      pathname: '/posts',
      title: '文章 · Walker',
      description: '公开文章',
      items: [{ url: `${SITE_ORIGIN}/posts/a`, name: 'A' }],
    });
    expect(col).toMatchObject({
      '@type': 'CollectionPage',
      '@id': `${SITE_ORIGIN}/posts#collection`,
      mainEntity: { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'A' }] },
    });

    const blogGraph = buildBlogPostingJsonLdGraph({
      pathname: '/posts/a',
      browsePath: '/posts',
      title: 'A',
      summary: '摘要',
      published: '2026-11-24T00:00:00.000Z',
      modified: '2026-11-24T00:00:00.000Z',
      image: '/images/hero.png',
      section: 'thinking',
      tags: ['arch'],
    });
    expect(blogGraph['@context']).toBe('https://schema.org');
    expect(blogGraph['@graph'].map((n) => n['@type'])).toEqual([
      'WebSite', 'WebPage', 'BlogPosting', 'Person', 'BreadcrumbList',
    ]);
    expect(blogGraph['@graph'][0]).toMatchObject({
      '@type': 'WebSite',
      publisher: { '@id': SITE_PERSON_ID },
    });
    expect(blogGraph['@graph'][2]).toMatchObject({
      image: `${SITE_ORIGIN}/images/hero.png`,
      headline: 'A',
      inLanguage: SITE_LANGUAGE,
    });
    expect(blogGraph['@graph'][4]).toMatchObject({
      '@type': 'BreadcrumbList',
      itemListElement: [
        expect.objectContaining({ position: 1 }),
        expect.objectContaining({ position: 2, name: '文章' }),
        expect.objectContaining({ position: 3, name: 'A' }),
      ],
    });
    expect(Object.keys(SITE_ROUTE_METADATA)).toEqual(['/', '/posts', '/graph', '/me', '/tools']);
    expect(SITE_ROUTE_METADATA['/posts']?.title).toBe('文章 · Walker — Dora 的 AI 工具与实践笔记');
    expect(SITE_ROUTE_METADATA['/tools']?.title).toBe('问 · Walker');
    expect(SITE_ROUTE_METADATA['/tools/result']).toBeUndefined();
    expect(SITE_ROUTE_METADATA['/ask']).toBeUndefined();
  });

  it('resolvePageHead 在 @walker/shared/i18n 与 @walker/shared/content 同源导出并覆盖静态/列表/人物/未知路由', () => {
    expect(resolvePageHeadFromI18n).toBe(resolvePageHead);
    expect(resolvePageHeadFromContent).toBe(resolvePageHead);

    const postsHead = resolvePageHead({
      kind: 'static',
      basePath: '/posts',
      locale: 'en',
      collectionItems: [{ url: `${SITE_ORIGIN}/en/posts/demo`, name: 'Demo' }],
      notFoundTitle: 'Not found',
      notFoundDesc: 'Missing',
    });
    expect(postsHead.htmlLang).toBe('en');
    expect(postsHead.canonicalPath).toBe('/en/posts');
    expect(postsHead.indexable).toBe(true);
    expect(postsHead.alternates.map((a) => a.hrefLang)).toEqual(['zh-CN', 'en', 'x-default']);
    expect(postsHead.schema['@graph'].some((n) => n['@type'] === 'CollectionPage')).toBe(true);

    const graphHead = resolvePageHead({
      kind: 'static',
      basePath: '/graph',
      locale: 'zh-CN',
      collectionItems: [{ url: `${SITE_ORIGIN}/posts/demo`, name: 'Demo' }],
      notFoundTitle: '没有这页',
      notFoundDesc: '缺失',
    });
    expect(graphHead.schema['@graph'].some((n) => n['@type'] === 'CollectionPage')).toBe(true);

    const meHead = resolvePageHead({
      kind: 'static',
      basePath: '/me',
      locale: 'zh-CN',
      notFoundTitle: '没有这页',
      notFoundDesc: '缺失',
    });
    expect(meHead.type).toBe('profile');
    expect(meHead.image).toBe(SITE_AUTHOR.image);
    expect(meHead.schema['@graph'].some((n) => n['@type'] === 'ProfilePage')).toBe(true);

    const toolsHead = resolvePageHead({
      kind: 'static',
      basePath: '/tools',
      locale: 'zh-CN',
      notFoundTitle: '没有这页',
      notFoundDesc: '缺失',
    });
    expect(toolsHead.indexable).toBe(false);

    const missingStatic = resolvePageHead({
      kind: 'static',
      basePath: '/no-such-page',
      locale: 'zh-CN',
      notFoundTitle: '没有这页',
      notFoundDesc: '缺失',
    });
    expect(missingStatic.indexable).toBe(false);
    expect(missingStatic.title).toBe('没有这页 · Walker');
  });

  it('resolvePageHead 统一文章页 dateModified、markdownPath、双语译文与未译回退语义', () => {
    const zhHead = resolvePageHead({
      kind: 'post',
      slug: 'demo',
      title: '示例文章',
      summary: '中文摘要',
      date: '2026-11-01',
      updated: '2026-11-02',
      revisedAt: '2026-11-05',
      image: '/images/cover.png',
      section: 'thinking',
      tags: ['arch'],
      isBrowse: true,
      readable: true,
      locale: 'zh-CN',
      availableLocales: ['zh-CN', 'en'],
    });
    expect(zhHead.canonicalPath).toBe('/posts/demo');
    expect(zhHead.markdownPath).toBe('/posts/demo/index.md');
    expect(zhHead.indexable).toBe(true);
    expect(zhHead.articleMeta?.modified).toBe('2026-11-05T00:00:00.000Z');
    expect(zhHead.alternates).toHaveLength(3);

    const nonBrowseTool = resolvePageHead({
      kind: 'post',
      slug: 'my-tool',
      title: '小工具',
      summary: '工具摘要',
      date: '2026-11-01',
      updated: '',
      section: 'tools',
      tags: [],
      isBrowse: false,
      readable: true,
      locale: 'zh-CN',
      availableLocales: ['zh-CN'],
    });
    expect(nonBrowseTool.markdownPath).toBe('');
    expect(nonBrowseTool.indexable).toBe(false);

    const enTranslated = resolvePageHead({
      kind: 'post',
      slug: 'demo',
      title: '示例文章',
      summary: '中文摘要',
      date: '2026-11-01',
      updated: '2026-11-02',
      revisedAt: '2026-11-05',
      section: 'thinking',
      tags: ['arch'],
      isBrowse: true,
      readable: true,
      locale: 'en',
      availableLocales: ['zh-CN', 'en'],
      translation: { title: 'Demo Essay', summary: 'EN summary', updated: '2026-11-08' },
    });
    expect(enTranslated.canonicalPath).toBe('/en/posts/demo');
    expect(enTranslated.indexable).toBe(true);
    expect(enTranslated.contentLanguage).toBe('en');
    expect(enTranslated.markdownPath).toBe('');
    expect(enTranslated.articleMeta?.modified).toBe('2026-11-08T00:00:00.000Z');
    expect(enTranslated.alternates).toHaveLength(3);

    const enFallback = resolvePageHead({
      kind: 'post',
      slug: 'demo',
      title: '示例文章',
      summary: '中文摘要',
      date: '2026-11-01',
      updated: '2026-11-02',
      section: 'thinking',
      tags: ['arch'],
      isBrowse: true,
      readable: true,
      locale: 'en',
      availableLocales: ['zh-CN'],
    });
    expect(enFallback.canonicalPath).toBe('/posts/demo');
    expect(enFallback.indexable).toBe(false);
    expect(enFallback.alternates).toEqual([]);
    expect(enFallback.contentLanguage).toBe('zh-CN');
    expect(enFallback.markdownPath).toBe('');
  });

  it('resolvePageHead 仅为中文首页声明 /index.md Markdown alternate', () => {
    expect(resolvePageHead({ kind: 'static', basePath: '/', locale: 'zh-CN' }).markdownPath).toBe('/index.md');
    expect(resolvePageHead({ kind: 'static', basePath: '/', locale: 'en' }).markdownPath).toBe('');
    expect(resolvePageHead({ kind: 'static', basePath: '/posts', locale: 'zh-CN' }).markdownPath).toBe('');
  });

  it('resolvePageHead 正确区分 history/version 的 selfPath JSON-LD 与 canonicalPath 及 not-found', () => {
    const activeHistory = resolvePageHead({
      kind: 'history',
      slug: 'demo',
      title: '示例文章',
      versionCount: 2,
      isRemoved: false,
      locale: 'zh-CN',
      historyTitleText: '版本历史 · 示例文章',
      historyDescText: '共 2 个版本',
      summaryOverride: '原文摘要',
    });
    expect(activeHistory.pathname).toBe('/posts/demo/history');
    expect(activeHistory.canonicalPath).toBe('/posts/demo');
    expect(activeHistory.schema['@graph'][2]).toMatchObject({
      '@type': 'WebPage',
      '@id': `${SITE_ORIGIN}/posts/demo/history#webpage`,
      url: `${SITE_ORIGIN}/posts/demo/history`,
      description: '原文摘要',
    });

    const removedVersion = resolvePageHead({
      kind: 'version',
      slug: 'old-post',
      title: '旧文章',
      version: 1,
      publishedAt: '2026-10-01',
      isRemoved: true,
      locale: 'zh-CN',
      versionDescText: '历史版本 v1',
    });
    expect(removedVersion.pathname).toBe('/posts/old-post/v/1');
    expect(removedVersion.canonicalPath).toBe('/posts/old-post/v/1');
    expect(removedVersion.indexable).toBe(false);

    const notFound = resolvePageHead({
      kind: 'not-found',
      pathname: '/missing',
      locale: 'zh-CN',
      title: '没有这页',
      description: '不存在',
    });
    expect(notFound.title).toBe('没有这页 · Walker');
    expect(notFound.indexable).toBe(false);
  });
});
