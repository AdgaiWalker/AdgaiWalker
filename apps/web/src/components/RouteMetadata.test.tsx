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
      expect(document.title).toBe('文章 · Walker');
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

  it('gives the assistant route its own noindex metadata instead of the 404 fallback', async () => {
    renderAt('/ask');

    await waitFor(() => {
      expect(document.title).toBe('小影 · Walker');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/ask');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('noindex, follow');
  });

  it('结果页沿用 noindex，但有独立 canonical', async () => {
    renderAt('/tools/result');

    await waitFor(() => {
      expect(document.title).toBe('下一步 · Walker');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/tools/result');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('noindex, follow');
  });

  it('关于我页对外身份是 Dora', async () => {
    renderAt('/me');

    await waitFor(() => {
      expect(document.title).toBe('Dora · 关于我');
    });
    expect(document.querySelector('meta[name="author"]')?.getAttribute('content')).toBe(
      'Dora',
    );
    expect(document.querySelector('#site-json-ld')?.textContent).toContain('"name":"Dora"');
  });

  it('keeps content hubs indexable with their own canonical', async () => {
    renderAt('/explore?view=project');

    await waitFor(() => {
      expect(document.title).toBe('探索 · Walker');
    });
    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://www.iwalk.pro/explore');
    expect(
      document.querySelector('meta[name="robots"]')?.getAttribute('content'),
    ).toBe('index, follow');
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
