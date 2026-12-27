import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as articleVersions from '../article-versions';
import {
  resetArticleVersionsShardsForTest,
  setArticleVersionsShardForTest,
} from '../article-versions';
import type { PrecomputedArticleVersionsShard } from '../shared/precomputed-types';
import { applyLiveContentIndex, resetContentIndexToStatic } from '../content';
import * as contentBodies from '../content-bodies';
import {
  resetLiveContentSyncStateForTest,
  setLiveContentOverriddenForTest,
} from '../lib/live-content';
import { resetPostShardsForTest } from '../post-shards';
import { PostDetailPage } from './PostDetailPage';
import { PostHistoryPage } from './PostHistoryPage';
import { PostVersionPage } from './PostVersionPage';

function renderRoute(initialEntry: string | { pathname: string; state?: unknown }) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/posts/:slug" element={<PostDetailPage />} />
        <Route path="/posts/:slug/history" element={<PostHistoryPage />} />
        <Route path="/posts/:slug/v/:version" element={<PostVersionPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Wiki 详情 / 版本历史 / 归档页', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.querySelectorAll('#__WALKER_PAGE_DATA__').forEach((el) => el.remove());
    resetArticleVersionsShardsForTest();
    resetPostShardsForTest();
    resetContentIndexToStatic();
    contentBodies.resetContentBodiesToStatic();
    resetLiveContentSyncStateForTest();
  });

  it('已下架文章的历史页与版本页按永久保留承诺正常展示，不误报不存在', async () => {
    const historyView = renderRoute('/posts/diary-2026-11-23/history');
    await screen.findByText(/原文章已下架，本历史版本按公开承诺永久保留/);
    expect(screen.queryByRole('heading', { name: '文章不存在' })).toBeNull();
    expect(screen.getByRole('link', { name: /v1/ })).toHaveAttribute('href', '/posts/diary-2026-11-23/v/1');
    historyView.unmount();

    const versionView = renderRoute('/posts/diary-2026-11-23/v/1');
    await screen.findByText(/原文章已下架，本历史版本按公开承诺永久保留/);
    expect(screen.queryByRole('heading', { name: '版本不存在' })).toBeNull();
    expect(versionView.container.querySelector('h1.article-title')).toHaveTextContent('测试');
  });

  it('历史页直接渲染构建期预计算折叠 Diff（含行号）与 120 行截断提示', async () => {
    setArticleVersionsShardForTest('diary-2026-11-23', {
      slug: 'diary-2026-11-23',
      versions: [
        {
          version: 1,
          note: '初稿',
          publishedAt: '2026-11-01T00:00:00Z',
          releaseId: 'r1',
          title: '测试文章',
          html: '<p>第一行</p>',
        },
        {
          version: 2,
          note: '小改',
          publishedAt: '2026-11-02T00:00:00Z',
          releaseId: 'r2',
          title: '测试文章',
          html: '<p>第二行改</p>',
          diff: {
            prevVersion: 1,
            addedCount: 1,
            removedCount: 1,
            hasChanges: true,
            lines: [
              { type: 'unchanged', text: '第一行', oldLineNumber: 1, newLineNumber: 1 },
              { type: 'removed', text: '第二行', oldLineNumber: 2 },
              { type: 'added', text: '第二行改', newLineNumber: 2 },
            ],
            truncatedCount: 0,
          },
        },
        {
          version: 3,
          note: '大改',
          publishedAt: '2026-11-03T00:00:00Z',
          releaseId: 'r3',
          title: '测试文章',
          html: '<p>全新内容</p>',
          diff: {
            prevVersion: 2,
            addedCount: 130,
            removedCount: 130,
            hasChanges: true,
            lines: Array.from({ length: 120 }, (_, idx) => ({
              type: 'added' as const,
              text: `new-line-${idx + 1}`,
              newLineNumber: idx + 1,
            })),
            truncatedCount: 140,
          },
        },
      ],
    });

    renderRoute('/posts/diary-2026-11-23/history');
    const v2Summary = screen.getByText('查看与 v1 的正文改动（+1 / -1 行）');
    const v3Summary = screen.getByText('查看与 v2 的正文改动（+130 / -130 行）');
    expect(v2Summary).toBeInTheDocument();
    expect(v3Summary).toBeInTheDocument();
    expect(screen.getByText('仅展示前 120 行改动，其余 140 行已截断。')).toBeInTheDocument();
    const v2Item = v2Summary.closest('li.version-item') as HTMLElement;
    const v3Item = v3Summary.closest('li.version-item') as HTMLElement;
    expect(v2Item.querySelector('.version-diff-ln-old')).toHaveTextContent('1');
    expect(v2Item.querySelector('.version-diff-ln-new')).toHaveTextContent('1');
    expect(v3Item.querySelector('.version-diff-ln-new')).toHaveTextContent('1');
  });

  it('文章详情页消费预渲染分片，露出纯文本 .md 链接，并将关联拆分为「被谁引用」与「延伸阅读」', async () => {
    const bodySpy = vi.spyOn(contentBodies, 'getPostBodyBySlug');
    renderRoute('/posts/ferry-theory');

    const mdLink = await screen.findByRole('link', { name: '纯文本 .md' });
    expect(mdLink).toHaveAttribute('href', '/posts/ferry-theory/index.md');
    expect(screen.getByText('被谁引用')).toBeInTheDocument();
    expect(screen.getByText('延伸阅读')).toBeInTheDocument();

    const backlinkSection = screen.getByText('被谁引用').closest('section');
    expect(backlinkSection).not.toBeNull();
    expect(within(backlinkSection!).getAllByRole('link').length).toBeGreaterThan(0);
    expect(bodySpy).not.toHaveBeenCalled();
  });

  it('R2 实时接管或新增无静态分片文章时回退正文包与 Markdown 渲染，未成篇双链渲染为待写态 span', async () => {
    setLiveContentOverriddenForTest(true);
    const spy = vi.spyOn(contentBodies, 'getPostBodyBySlug').mockReturnValue(
      '这里引用一篇 [[not-yet-written-note|待写示例]]。',
    );
    const view419 = renderRoute('/posts/419a2f');
    await waitFor(() => {
      const unresolved = view419.container.querySelector('span.wikilink-unresolved[title="待写词条"]');
      expect(unresolved).not.toBeNull();
      expect(unresolved?.textContent).toBe('待写示例');
    });
    expect(view419.container.textContent).not.toContain('[[');
    view419.unmount();
    spy.mockRestore();

    setLiveContentOverriddenForTest(false);
    applyLiveContentIndex([
      {
        slug: 'instant-r2-post',
        title: '1 秒实时新文章',
        date: '2026-12-27',
        updated: '2026-12-27',
        type: 'knowledge',
        summary: '瞬时发布测试',
        body: '',
        tags: [],
        visibility: 'public',
        published: true,
      },
    ]);
    contentBodies.applyLiveContentBodies({
      'instant-r2-post': '## 实时小节\n\n无需重新构建即可阅读 [[pending-idea|未来点子]]。',
    });
    const instantView = renderRoute('/posts/instant-r2-post');
    await waitFor(() => {
      expect(instantView.container.querySelector('.prose h2')).toHaveTextContent('实时小节');
    });
    expect(instantView.container.querySelector('span.wikilink-unresolved')).toHaveTextContent('未来点子');
  });

  it('长文暴露窄屏折叠目录并在点选后收起与同步 aria-current；来源状态驱动顶部原路返回；多互链文章提供 1-Hop 本文脉络', async () => {
    const longView = renderRoute({
      pathname: '/posts/design-principles',
      state: { fromBrowse: { href: '/posts?c=make&q=%E5%87%8F%E6%B3%95', label: '造物', scrollY: 320 } },
    });
    expect(screen.getByRole('link', { name: '◂ 造物' })).toHaveAttribute('href', '/posts?c=make&q=%E5%87%8F%E6%B3%95');
    await waitFor(() => {
      expect(longView.container.querySelector('details.article-toc-inline')).not.toBeNull();
    });
    const inlineToc = longView.container.querySelector('details.article-toc-inline') as HTMLDetailsElement;
    inlineToc.open = true;
    const links = within(inlineToc).getAllByRole('link');
    const targetSection = links[1] ?? links[0]!;
    fireEvent.click(targetSection);
    expect(inlineToc.open).toBe(false);
    expect(targetSection).toHaveAttribute('aria-current', 'location');
    expect(longView.container.querySelector('details.article-local-graph')).toBeNull();
    longView.unmount();

    const graphView = renderRoute('/posts/ferry-theory');
    await waitFor(() => {
      expect(graphView.container.querySelector('details.article-local-graph > summary')?.textContent).toBe('本文脉络');
    });
    graphView.unmount();
  });

  it('单篇系列隐藏 kicker 系列序号；多篇系列 kicker 可点击进入 ?series= 列表', async () => {
    const singletonView = renderRoute('/posts/bot');
    await waitFor(() => {
      expect(singletonView.container.querySelector('.prose')).not.toBeNull();
    });
    const singletonKicker = singletonView.container.querySelector('p.kicker');
    expect(singletonKicker?.textContent).not.toContain('工程');
    expect(singletonKicker?.textContent).not.toContain('1/1');
    singletonView.unmount();

    const multiView = renderRoute('/posts/ferry-theory');
    const multiKicker = multiView.container.querySelector('p.kicker') as HTMLElement;
    expect(within(multiKicker).getByRole('link', { name: 'Ferry 1/4' })).toHaveAttribute(
      'href',
      '/posts?series=Ferry',
    );
    multiView.unmount();
  });

  it('实质修订文章在修订元信息展示修订日期与版本历史链接', async () => {
    renderRoute('/posts/2026-11-19');
    await waitFor(() => {
      expect(screen.getByRole('link', { name: '已更新 2 次' })).toBeInTheDocument();
    });
    const revisionLabel = screen.getByText('修订');
    const dd = revisionLabel.closest('div')?.querySelector('dd');
    expect(dd).not.toBeNull();
    expect(dd?.querySelector('time')).toHaveAttribute('datetime', '2026-12-01');
    expect(dd?.querySelector('time')).toHaveTextContent('2026-12-01');
    expect(within(dd!).getByRole('link', { name: '已更新 2 次' })).toHaveAttribute(
      'href',
      '/posts/2026-11-19/history',
    );
  });

  it('严格校验 #__WALKER_PAGE_DATA__ 的 kind/slug，命中同路由零闪烁水合、跨路由绝不串台', async () => {
    const script = document.createElement('script');
    script.id = '__WALKER_PAGE_DATA__';
    script.type = 'application/json';
    script.textContent = JSON.stringify({
      kind: 'post',
      slug: 'bot',
      locale: 'zh-CN',
      data: {
        slug: 'bot',
        html: '<p data-inline-hydrated="bot">内联水合内容</p>',
        toc: [],
        backlinks: [],
        outgoingSlugs: [],
      },
    });
    document.head.appendChild(script);

    // 跨路由访问 ferry-theory 时，不得水合 bot 的内联数据
    const ferryView = renderRoute('/posts/ferry-theory');
    expect(ferryView.container.querySelector('[data-inline-hydrated="bot"]')).toBeNull();
    await screen.findByRole('link', { name: '纯文本 .md' });
    expect(ferryView.container.querySelector('[data-inline-hydrated="bot"]')).toBeNull();
    ferryView.unmount();

    // 同路由访问 bot 时，首帧即同步水合
    const botView = renderRoute('/posts/bot');
    expect(botView.container.querySelector('[data-inline-hydrated="bot"]')).toHaveTextContent('内联水合内容');
  });

  it('SPA 跨文章跳转历史页时在分片加载期间显示加载态，绝不残留上一篇版本列表或误报不存在', async () => {
    setArticleVersionsShardForTest('diary-2026-11-23', {
      slug: 'diary-2026-11-23',
      versions: [
        {
          version: 1,
          note: '仅属于文章A的旧说明',
          publishedAt: '2026-11-01T00:00:00Z',
          releaseId: 'r-a1',
          title: '文章A',
          html: '<p>文章A旧正文</p>',
        },
      ],
    });

    let resolveB!: (value: PrecomputedArticleVersionsShard | null) => void;
    const pendingB = new Promise<PrecomputedArticleVersionsShard | null>((resolve) => {
      resolveB = resolve;
    });
    vi.spyOn(articleVersions, 'hasArticleVersionShard').mockReturnValue(true);
    vi.spyOn(articleVersions, 'getCachedArticleVersionsShard').mockImplementation((slug) =>
      slug === 'diary-2026-11-23'
        ? {
            slug: 'diary-2026-11-23',
            versions: [
              {
                version: 1,
                note: '仅属于文章A的旧说明',
                publishedAt: '2026-11-01T00:00:00Z',
                releaseId: 'r-a1',
                title: '文章A',
                html: '<p>文章A旧正文</p>',
              },
            ],
          }
        : null,
    );
    vi.spyOn(articleVersions, 'loadArticleVersionsShard').mockImplementation(() => pendingB);

    const { container } = render(
      <MemoryRouter initialEntries={['/posts/diary-2026-11-23/history']}>
        <nav>
          <Link to="/posts/2026-11-19/history">跳到文章B历史</Link>
        </nav>
        <Routes>
          <Route path="/posts/:slug/history" element={<PostHistoryPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('仅属于文章A的旧说明')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: '跳到文章B历史' }));
    expect(container.querySelector('.page-loading')).not.toBeNull();
    expect(screen.queryByText('仅属于文章A的旧说明')).toBeNull();
    expect(screen.queryByRole('heading', { name: '文章不存在' })).toBeNull();

    resolveB({
      slug: '2026-11-19',
      versions: [
        {
          version: 1,
          note: '文章B的新版本说明',
          publishedAt: '2026-12-01T00:00:00Z',
          releaseId: 'r-b1',
          title: '文章B',
          html: '<p>文章B正文</p>',
        },
      ],
    });
    expect(await screen.findByText('文章B的新版本说明')).toBeInTheDocument();
  });

  it('SPA 跨文章跳转版本页时在分片加载期间显示加载态，绝不残留上一篇版本正文或误报不存在', async () => {
    let resolveB!: (value: PrecomputedArticleVersionsShard | null) => void;
    const pendingB = new Promise<PrecomputedArticleVersionsShard | null>((resolve) => {
      resolveB = resolve;
    });
    vi.spyOn(articleVersions, 'hasArticleVersionShard').mockReturnValue(true);
    vi.spyOn(articleVersions, 'getCachedArticleVersionsShard').mockImplementation((slug) =>
      slug === 'diary-2026-11-23'
        ? {
            slug: 'diary-2026-11-23',
            versions: [
              {
                version: 1,
                note: '旧版说明A',
                publishedAt: '2026-11-01T00:00:00Z',
                releaseId: 'r-a1',
                title: '文章A',
                html: '<p data-version-body="a">文章A旧版本正文</p>',
              },
            ],
          }
        : null,
    );
    vi.spyOn(articleVersions, 'loadArticleVersionsShard').mockImplementation(() => pendingB);

    const { container } = render(
      <MemoryRouter initialEntries={['/posts/diary-2026-11-23/v/1']}>
        <nav>
          <Link to="/posts/2026-11-19/v/1">跳到文章B版本1</Link>
        </nav>
        <Routes>
          <Route path="/posts/:slug/v/:version" element={<PostVersionPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(container.querySelector('[data-version-body="a"]')).toHaveTextContent('文章A旧版本正文');

    fireEvent.click(screen.getByRole('link', { name: '跳到文章B版本1' }));
    expect(container.querySelector('.page-loading')).not.toBeNull();
    expect(container.querySelector('[data-version-body="a"]')).toBeNull();
    expect(screen.queryByRole('heading', { name: '版本不存在' })).toBeNull();

    resolveB({
      slug: '2026-11-19',
      versions: [
        {
          version: 1,
          note: '新版说明B',
          publishedAt: '2026-12-01T00:00:00Z',
          releaseId: 'r-b1',
          title: '文章B',
          html: '<p data-version-body="b">文章B版本1正文</p>',
        },
      ],
    });
    await waitFor(() => {
      expect(container.querySelector('[data-version-body="b"]')).toHaveTextContent('文章B版本1正文');
    });
  });
});
