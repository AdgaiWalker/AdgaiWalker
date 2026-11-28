import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publicApi } from '../api/public-api';
import { getBrowseItems } from '../content';
import { chapterOf } from '../shared/chapters';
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

  it('支持 ?q= 全文检索 Wiki 正文，且切换章节链接保留当前检索词', () => {
    renderAt('/posts?q=烧烤架散热');
    expect(screen.getByRole('link', { name: /我的生产力装备/ })).toBeInTheDocument();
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
});
