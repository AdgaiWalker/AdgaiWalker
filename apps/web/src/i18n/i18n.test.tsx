import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SiteHeader } from '../components/shell/SiteHeader';
import { RouteMetadata } from '../components/RouteMetadata';
import { HomePage } from '../pages/HomePage';
import { MePage } from '../pages/MePage';
import { PostDetailPage } from '../pages/PostDetailPage';
import { getBrowseItems } from '../content';

describe('公开站多语言路由与界面切换', () => {
  it('页眉语言切换器保持当前页面路径并携带正确的 hrefLang / lang', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/posts/dorazoom?ref=nav']}>
        <SiteHeader />
      </MemoryRouter>,
    );
    const toEn = screen.getByRole('link', { name: /English/i });
    expect(toEn).toHaveAttribute('href', '/en/posts/dorazoom?ref=nav');
    expect(toEn).toHaveAttribute('hreflang', 'en');
    expect(toEn).toHaveAttribute('lang', 'en');
    expect(toEn.textContent).toBe('EN');
    unmount();

    render(
      <MemoryRouter initialEntries={['/en/posts/dorazoom?ref=nav']}>
        <SiteHeader />
      </MemoryRouter>,
    );
    const toZh = screen.getByRole('link', { name: /中文/ });
    expect(toZh).toHaveAttribute('href', '/posts/dorazoom?ref=nav');
    expect(toZh).toHaveAttribute('hreflang', 'zh-CN');
    expect(toZh).toHaveAttribute('lang', 'zh-CN');
    expect(toZh.textContent).toBe('中文');
  });

  it('英文首页与关于我渲染英文自述与导航路径', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/en']}>
        <HomePage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Hi, I'm Dora.");
    expect(screen.getByRole('link', { name: 'More about me' })).toHaveAttribute('href', '/en/me');
    unmount();

    render(
      <MemoryRouter initialEntries={['/en/me']}>
        <MePage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('About');
    expect(screen.getByRole('heading', { name: 'What I do' })).toBeInTheDocument();
  });

  it('英文模式访问未翻译文章时展示轻提示并在正文标注 lang="zh-CN"，canonical 回退主文', async () => {
    const sample = getBrowseItems()[0]!;
    const { container } = render(
      <MemoryRouter initialEntries={[`/en/posts/${sample.slug}`]}>
        <RouteMetadata />
        <Routes>
          <Route path="/en/posts/:slug" element={<PostDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByLabelText('Translation notice')).toBeInTheDocument();
    await waitFor(() => {
      const prose = container.querySelector('.prose');
      expect(prose).not.toBeNull();
      expect(prose).toHaveAttribute('lang', 'zh-CN');
    });
    expect(document.documentElement.lang).toBe('en');
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    expect(canonical?.href).toContain(`/posts/${encodeURIComponent(sample.slug)}`);
    expect(canonical?.href).not.toContain('/en/posts/');
  });
});
