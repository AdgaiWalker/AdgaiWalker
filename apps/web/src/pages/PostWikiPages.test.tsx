import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as articleVersions from '../article-versions';
import * as contentBodies from '../content-bodies';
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
  });

  it('已下架文章的历史页与版本页按永久保留承诺正常展示，不误报不存在', () => {
    const historyView = renderRoute('/posts/diary-2026-11-23/history');
    expect(screen.queryByRole('heading', { name: '文章不存在' })).toBeNull();
    expect(screen.getByText(/原文章已下架，本历史版本按公开承诺永久保留/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /v1/ })).toHaveAttribute('href', '/posts/diary-2026-11-23/v/1');
    historyView.unmount();

    const versionView = renderRoute('/posts/diary-2026-11-23/v/1');
    expect(screen.queryByRole('heading', { name: '版本不存在' })).toBeNull();
    expect(screen.getByText(/原文章已下架，本历史版本按公开承诺永久保留/)).toBeInTheDocument();
    expect(versionView.container.querySelector('h1.article-title')).toHaveTextContent('测试');
  });

  it('历史页对 v2+ 计算行级折叠 Diff，超出阈值诚实提示截断', () => {
    const bigOld = Array.from({ length: 130 }, (_, i) => `old-line-${i + 1}`).join('\n');
    const bigNew = Array.from({ length: 130 }, (_, i) => `new-line-${i + 1}`).join('\n');
    vi.spyOn(articleVersions, 'getArticleVersions').mockReturnValue([
      {
        version: 1,
        note: '初稿',
        publishedAt: '2026-11-01T00:00:00Z',
        releaseId: 'r1',
        title: '测试文章',
        body: `---\ntitle: 测试文章\n---\n第一行\n第二行\n${bigOld}`,
      },
      {
        version: 2,
        note: '小改',
        publishedAt: '2026-11-02T00:00:00Z',
        releaseId: 'r2',
        title: '测试文章',
        body: `---\ntitle: 测试文章\n---\n第一行\n第二行改\n${bigOld}`,
      },
      {
        version: 3,
        note: '大改',
        publishedAt: '2026-11-03T00:00:00Z',
        releaseId: 'r3',
        title: '测试文章',
        body: `---\ntitle: 测试文章\n---\n第一行\n${bigNew}`,
      },
    ]);

    renderRoute('/posts/diary-2026-11-23/history');
    expect(screen.getByText('查看与 v1 的正文改动（+1 / -1 行）')).toBeInTheDocument();
    expect(screen.getByText(/查看与 v2 的正文改动（\+\d+ \/ -\d+ 行）/)).toBeInTheDocument();
    expect(screen.getByText(/仅展示前 120 行改动，其余 \d+ 行已截断/)).toBeInTheDocument();
  });

  it('文章详情页露出纯文本 .md 链接，并将关联拆分为「被谁引用」与「延伸阅读」', () => {
    renderRoute('/posts/ferry-theory');
    expect(screen.getByRole('link', { name: '纯文本 .md' })).toHaveAttribute(
      'href',
      '/posts/ferry-theory/index.md',
    );
    expect(screen.getByText('被谁引用')).toBeInTheDocument();
    expect(screen.getByText('延伸阅读')).toBeInTheDocument();

    const backlinkSection = screen.getByText('被谁引用').closest('section');
    expect(backlinkSection).not.toBeNull();
    expect(within(backlinkSection!).getAllByRole('link').length).toBeGreaterThan(0);
  });

  it('未成篇双链在详情页渲染为待写态 span 而不是裸 [[...]]', () => {
    vi.spyOn(contentBodies, 'getPostBodyBySlug').mockReturnValue(
      '这里引用一篇 [[not-yet-written-note|待写示例]]。',
    );
    const { container } = renderRoute('/posts/419a2f');
    const unresolved = container.querySelector('span.wikilink-unresolved[title="待写词条"]');
    expect(unresolved).not.toBeNull();
    expect(unresolved?.textContent).toBe('待写示例');
    expect(container.textContent).not.toContain('[[');
  });

  it('长文暴露窄屏折叠目录并在点选后收起；来源状态驱动顶部原路返回；多互链文章在文末提供按需 1-Hop 本文脉络', () => {
    const longView = renderRoute({
      pathname: '/posts/design-principles',
      state: { fromBrowse: { href: '/posts?c=make&q=%E5%87%8F%E6%B3%95', label: '造物', scrollY: 320 } },
    });
    expect(screen.getByRole('link', { name: '◂ 造物' })).toHaveAttribute('href', '/posts?c=make&q=%E5%87%8F%E6%B3%95');
    const inlineToc = longView.container.querySelector('details.article-toc-inline') as HTMLDetailsElement;
    expect(inlineToc).not.toBeNull();
    inlineToc.open = true;
    const firstSection = within(inlineToc).getAllByRole('link')[0]!;
    fireEvent.click(firstSection);
    expect(inlineToc.open).toBe(false);
    expect(longView.container.querySelector('details.article-local-graph')).toBeNull();
    longView.unmount();

    const graphView = renderRoute('/posts/ferry-theory');
    expect(graphView.container.querySelector('details.article-local-graph > summary')?.textContent).toBe('本文脉络');
    graphView.unmount();
  });

  it('单篇系列隐藏 kicker 系列序号；多篇系列 kicker 可点击进入 ?series= 列表', () => {
    const singletonView = renderRoute('/posts/bot');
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

  it('实质修订文章在修订元信息展示修订日期与版本历史链接', () => {
    renderRoute('/posts/2026-11-19');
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
});
