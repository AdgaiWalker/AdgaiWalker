import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chapterOf, comparePostsByActivityDesc } from '@walker/shared/content';
import { publicApi } from '../api/public-api';
import { getBrowseItems } from '../content';
import { WEB_ROUTES } from '../shared/routes';
import { PostsPage } from './PostsPage';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PostsPage />
    </MemoryRouter>,
  );
}

describe('PostsPage 文章目录（Wiki 索引）', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('默认列出全部文章，并按年分组', () => {
    renderAt('/posts');
    const total = getBrowseItems().length;
    expect(screen.getAllByRole('listitem')).toHaveLength(total);
    const tabs = within(screen.getByRole('navigation', { name: '章节' }));
    expect(tabs.getByRole('link', { name: '全部' })).toHaveAttribute('aria-current', 'page');
  });

  it('?c=make 只列造物章，并点亮对应页签', () => {
    renderAt('/posts?c=make');
    const expected = getBrowseItems().filter((item) => chapterOf(item) === 'make').length;
    expect(screen.getAllByRole('listitem')).toHaveLength(expected);
    const tabs = within(screen.getByRole('navigation', { name: '章节' }));
    expect(tabs.getByRole('link', { name: /造物/ })).toHaveAttribute('aria-current', 'page');
  });

  it('非法章节键回落到全部；右侧可进入脉络', () => {
    renderAt('/posts?c=lab');
    expect(screen.getAllByRole('listitem')).toHaveLength(getBrowseItems().length);
    expect(screen.getByRole('link', { name: '脉络' })).toHaveAttribute('href', WEB_ROUTES.graph);
  });

  it('支持 ?q= 全文检索 Wiki 正文，且切换章节链接保留当前检索词', async () => {
    renderAt('/posts?q=烧烤架散热');
    expect(await screen.findByRole('link', { name: /我的生产力装备/ })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    const tabs = within(screen.getByRole('navigation', { name: '章节' }));
    expect(tabs.getByRole('link', { name: /用好/ })).toHaveAttribute(
      'href',
      `/posts?c=use&q=${encodeURIComponent('烧烤架散热')}`,
    );
    expect(tabs.getByRole('link', { name: '全部' })).toHaveAttribute(
      'href',
      `/posts?q=${encodeURIComponent('烧烤架散热')}`,
    );
  });

  it('搜空词 >=2 字在 600ms 防抖后上报 searchMiss，且同会话内去重不重复上报', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(publicApi, 'searchMiss').mockResolvedValue({ ok: true });

    const first = renderAt('/posts?q=%E7%BC%BA%E5%A4%B1%E8%AF%8D%E6%9D%A1%E4%B8%80');
    await act(async () => {});
    expect(spy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('缺失词条一');
    first.unmount();

    const second = renderAt('/posts?q=%E7%BC%BA%E5%A4%B1%E8%AF%8D%E6%9D%A1%E4%B8%80');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(spy).toHaveBeenCalledTimes(1);
    second.unmount();

    // 单字符不触发上报
    renderAt('/posts?q=x');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('按活跃度排序时跨日修订文章排在首位并展示修订标记', () => {
    renderAt('/posts');
    const expected = [...getBrowseItems()].sort(comparePostsByActivityDesc);
    const listItems = screen.getAllByRole('listitem');
    expect(within(listItems[0]!).getByRole('link')).toHaveAttribute('href', `/posts/${expected[0]!.slug}`);
    const hrefs = listItems.map((li) => within(li).getByRole('link').getAttribute('href'));
    const idxRevised = hrefs.indexOf('/posts/2026-11-19');
    const idxNewerFirst = hrefs.indexOf('/posts/bot-physical-body');
    expect(idxRevised).toBeGreaterThanOrEqual(0);
    expect(idxNewerFirst).toBeGreaterThan(idxRevised);
    expect(within(listItems[idxRevised]!).getByText('修订')).toHaveAttribute(
      'title',
      '首发 2026-11-19 · 修订 2026-12-01',
    );
  });

  it('?series=<name> 按 1..N 顺序列出同系列文章，并提供简洁系列头与全部文章返回链接', () => {
    renderAt('/posts?series=Ferry');
    expect(screen.getByRole('heading', { level: 1, name: /Ferry · 4 篇/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '全部文章' })).toHaveAttribute('href', WEB_ROUTES.browse);
    const slugs = screen
      .getAllByRole('listitem')
      .map((li) => within(li).getByRole('link').getAttribute('href'));
    expect(slugs).toEqual([
      '/posts/ferry-theory',
      '/posts/ferry-spec',
      '/posts/walkcraft-skill-craft',
      '/posts/side-hustle-blueprint',
    ]);
  });

  it('?series=不存在的系列 展示 0 篇与空状态提示', () => {
    renderAt('/posts?series=%E4%B8%8D%E5%AD%98%E5%9C%A8');
    expect(screen.getByRole('heading', { level: 1, name: /不存在 · 0 篇/ })).toBeInTheDocument();
    expect(screen.getByText('没有找到这个系列。')).toBeInTheDocument();
  });
});
