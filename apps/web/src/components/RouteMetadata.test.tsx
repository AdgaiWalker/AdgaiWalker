import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { RouteMetadata } from './RouteMetadata';

function renderAt(pathname: string) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <RouteMetadata />
    </MemoryRouter>,
  );
}

describe('RouteMetadata', () => {
  beforeEach(() => {
    document.head.innerHTML = '<title>Walker</title>';
  });

  it('sets article metadata from the generated content model', async () => {
    renderAt('/posts/lobster-core-value');

    await waitFor(() => {
      expect(document.title).toBe('龙虾的核心价值 · Walker');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/posts/lobster-core-value');
    expect(
      document
        .querySelector('link[rel="alternate"][type="text/markdown"]')
        ?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/posts/lobster-core-value/index.md');
    expect(
      document.querySelector('meta[property="og:type"]')?.getAttribute('content'),
    ).toBe('article');
    expect(
      document.querySelector('#site-json-ld')?.textContent,
    ).toContain('BlogPosting');
  });

  it('clears article-only metadata on a collection route', async () => {
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta property="article:tag" content="old"><link rel="alternate" type="text/markdown" href="/old.md">',
    );
    renderAt('/posts');

    await waitFor(() => {
      expect(document.title).toBe('文章 · Walker — Dora 的 AI 工具与实践笔记');
    });
    expect(document.querySelector('meta[property^="article:"]')).toBeNull();
    expect(
      document.querySelector('link[rel="alternate"][type="text/markdown"]'),
    ).toBeNull();
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/posts');
    expect(
      document.querySelector('#site-json-ld')?.textContent,
    ).toContain('CollectionPage');
  });

  it('marks the ask route noindex with its own canonical', async () => {
    renderAt('/tools');

    await waitFor(() => {
      expect(document.title).toBe('问 · Walker');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/tools');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('noindex, follow');
  });

  it('sets homepage and graph metadata as indexable with canonical URLs', async () => {
    renderAt('/');

    await waitFor(() => {
      expect(document.title).toBe('Walker · Dora — 普通人用得上的 AI 基建、工具与实践');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('index, follow');

    renderAt('/graph');

    await waitFor(() => {
      expect(document.title).toBe('脉络 · Walker — 文章之间的引用关系图');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/graph');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('index, follow');
  });

  it('marks unknown routes noindex with fallback title', async () => {
    renderAt('/no-such-page');

    await waitFor(() => {
      expect(document.title).toBe('没有这页 · Walker');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/no-such-page');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('noindex, follow');
  });

  it('关于我页对外身份是 Dora', async () => {
    renderAt('/me');

    await waitFor(() => {
      expect(document.title).toBe('Dora · 关于我 — AI 实践者与公开笔记本');
    });
    expect(document.querySelector('meta[name="author"]')?.getAttribute('content')).toBe(
      'Dora',
    );
    expect(document.querySelector('#site-json-ld')?.textContent).toContain('"name":"Dora"');
  });

  it('已下架文章历史页与版本页输出归档标题与 noindex', async () => {
    renderAt('/posts/diary-2026-11-23/history');
    await waitFor(() => {
      expect(document.title).toContain('版本历史');
    });
    expect(document.title).not.toContain('没有这页');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, follow');

    renderAt('/posts/diary-2026-11-23/v/1');
    await waitFor(() => {
      expect(document.title).toContain('v1');
    });
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, follow');
  });
});
