import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { GeneratedContentItem } from '@walker/shared/content';
import type { PrerenderContext } from './prerender-html';
import { prerenderStaticPages } from './prerender-pages';

function makeDoc(overrides: Partial<GeneratedContentItem> = {}): GeneratedContentItem {
  return {
    slug: 'sample-post',
    title: 'Sample Post',
    date: '2026-12-01',
    updated: '2026-12-01',
    author: 'Dora',
    type: 'essay',
    form: 'essay',
    domain: 'ai',
    intent: 'share',
    valueMode: 'insight',
    status: 'published',
    summary: 'A sample public post.',
    body: 'Body text.',
    tags: [],
    level: '',
    emoji: '',
    image: '',
    url: '',
    visibility: 'public',
    published: true,
    versionCount: 1,
    revisedAt: '',
    hall: '',
    series: '',
    seriesOrder: null,
    related: [],
    aiUsePolicy: {
      level: 'AI-2',
      readable: true,
      citable: true,
      actionable: false,
      reason: 'ok',
    },
    resources: [],
    ...overrides,
  };
}

function renderToTmp(docs: GeneratedContentItem[]): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-prerender-a05-'));
  const ctx: PrerenderContext = {
    distDir: tmp,
    viteTemplate: '<!doctype html><html lang="zh-CN"><head><!--HEAD--></head><body><div id="root"></div></body></html>',
    publicItems: docs,
    docs,
    allBySlug: new Map(docs.map((doc) => [doc.slug, doc])),
    translationsByLocale: new Map(),
    articleVersions: {},
    buildId: 'test',
    gitCommit: 'test',
    contentHashesBySlug: new Map(),
    renderMarkdown: (md) => md,
  };
  prerenderStaticPages(ctx);
  return tmp;
}

test('prerenderStaticPages strips withdrawn/unreadable dorazoom slug and falls back to external link', () => {
  const tmpMissing = renderToTmp([makeDoc({ slug: 'bot-physical-body' })]);
  const tmpUnreadable = renderToTmp([
    makeDoc({
      slug: 'dorazoom',
      type: 'project',
      aiUsePolicy: { level: 'AI-0', readable: false, citable: false, actionable: false, reason: 'withdrawn' },
    }),
  ]);

  try {
    const extractWorkSection = (html: string, rel: string): string => {
      const match = html.match(/<section id="work"[\s\S]*?<\/section>/);
      assert.ok(match, `${rel} missing #work section`);
      return match[0];
    };

    for (const dir of [tmpMissing, tmpUnreadable]) {
      for (const rel of ['index.html', 'en/index.html']) {
        const workHtml = extractWorkSection(fs.readFileSync(path.join(dir, rel), 'utf8'), rel);
        assert.equal(workHtml.includes('href="/posts/dorazoom"'), false, `${rel} #work leaked /posts/dorazoom`);
        assert.equal(workHtml.includes('href="/en/posts/dorazoom"'), false, `${rel} #work leaked /en/posts/dorazoom`);
        assert.equal(
          workHtml.includes('href="https://dorazoom.goodloop.si/"'),
          true,
          `${rel} #work did not fall back to https://dorazoom.goodloop.si/`,
        );
      }
      for (const rel of ['me/index.html', 'en/me/index.html']) {
        const html = fs.readFileSync(path.join(dir, rel), 'utf8');
        assert.equal(html.includes('href="/posts/dorazoom"'), false, `${rel} leaked /posts/dorazoom`);
        assert.equal(html.includes('href="/en/posts/dorazoom"'), false, `${rel} leaked /en/posts/dorazoom`);
        assert.equal(
          html.includes('href="https://dorazoom.goodloop.si/"'),
          true,
          `${rel} did not fall back to https://dorazoom.goodloop.si/`,
        );
      }
    }

    const unreadableMe = fs.readFileSync(path.join(tmpUnreadable, 'me/index.html'), 'utf8');
    assert.equal(
      unreadableMe.includes('href="/posts/bot-physical-body"'),
      false,
      'me/index.html leaked withdrawn aboutLink',
    );
  } finally {
    fs.rmSync(tmpMissing, { recursive: true, force: true });
    fs.rmSync(tmpUnreadable, { recursive: true, force: true });
  }
});

test('prerenderStaticPages excludes items with missing visibility from readableSlugs', () => {
  const tmpMissingVisibility = renderToTmp([
    makeDoc({
      slug: 'dorazoom',
      type: 'project',
      visibility: undefined as unknown as 'public',
    }),
    makeDoc({
      slug: 'bot-physical-body',
      visibility: undefined as unknown as 'public',
    }),
  ]);

  try {
    for (const rel of ['index.html', 'en/index.html']) {
      const html = fs.readFileSync(path.join(tmpMissingVisibility, rel), 'utf8');
      const match = html.match(/<section id="work"[\s\S]*?<\/section>/);
      assert.ok(match, `${rel} missing #work section`);
      assert.equal(match[0].includes('href="/posts/dorazoom"'), false, `${rel} #work leaked /posts/dorazoom`);
      assert.equal(match[0].includes('href="/en/posts/dorazoom"'), false, `${rel} #work leaked /en/posts/dorazoom`);
      assert.equal(
        match[0].includes('href="https://dorazoom.goodloop.si/"'),
        true,
        `${rel} #work did not fall back to https://dorazoom.goodloop.si/`,
      );
    }

    for (const rel of ['me/index.html', 'en/me/index.html']) {
      const html = fs.readFileSync(path.join(tmpMissingVisibility, rel), 'utf8');
      assert.equal(html.includes('href="/posts/dorazoom"'), false, `${rel} leaked /posts/dorazoom`);
      assert.equal(html.includes('href="/en/posts/dorazoom"'), false, `${rel} leaked /en/posts/dorazoom`);
      assert.equal(html.includes('href="/posts/bot-physical-body"'), false, `${rel} leaked /posts/bot-physical-body`);
      assert.equal(html.includes('href="/en/posts/bot-physical-body"'), false, `${rel} leaked /en/posts/bot-physical-body`);
      assert.equal(
        html.includes('href="https://dorazoom.goodloop.si/"'),
        true,
        `${rel} did not fall back to https://dorazoom.goodloop.si/`,
      );
    }
  } finally {
    fs.rmSync(tmpMissingVisibility, { recursive: true, force: true });
  }
});
