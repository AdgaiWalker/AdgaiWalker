import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { comparePostsByActivityDesc } from '@walker/shared';
import { getBrowseItems } from '../content';
import { WEB_ROUTES } from '../shared/routes';
import { HomePage } from './HomePage';

function renderHome() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route index element={<HomePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('HomePage 一张纸', () => {
  it('开场保留个人简介与使命主张，并包含 作品 / 文章 / 在线', () => {
    renderHome();
    expect(screen.getByRole('heading', { level: 1, name: '你好，我是 Dora。' })).toBeInTheDocument();
    expect(screen.getByText(/05 年生，黑河学院 24 级艺术生，AI 实践主义者/)).toBeInTheDocument();
    expect(screen.queryByText(/Walker 是我给自己的状态/)).toBeNull();
    expect(screen.getByText(/我致力于探索如何帮人看见、用好 AI/)).toBeInTheDocument();
    expect(screen.getByText(/记下人生余下 29 年/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '更多关于我' })).toHaveAttribute('href', WEB_ROUTES.me);
    for (const label of ['作品', '文章', '在线']) {
      expect(screen.getByRole('heading', { level: 2, name: label })).toBeInTheDocument();
    }
    const postsSection = screen.getByRole('region', { name: '文章' });
    expect(within(postsSection).getByRole('link', { name: '全部' })).toHaveAttribute(
      'href',
      WEB_ROUTES.browse,
    );
    expect(within(postsSection).getByText('先读')).toBeInTheDocument();
    expect(within(postsSection).getByRole('link', { name: '我的畏惧，也是动力' })).toHaveAttribute(
      'href',
      '/posts/fear-as-fuel',
    );
    expect(within(postsSection).getByRole('link', { name: '把害怕开始变成可执行动作' })).toHaveAttribute(
      'href',
      '/posts/419a2f',
    );
    expect(within(postsSection).getByRole('link', { name: '点子是不分时空的资产' })).toHaveAttribute(
      'href',
      '/posts/ideas-beyond-time',
    );
  });

  it('作品区让版面直接说明，将开源小工具收进折叠栏；在线区包含 X、微信与新邮箱', () => {
    renderHome();
    const workSection = screen.getByRole('region', { name: '作品' });
    expect(within(workSection).getByRole('link', { name: 'DoraZoom' })).toHaveAttribute(
      'href',
      '/posts/dorazoom',
    );
    expect(within(workSection).getByRole('link', { name: '今日新词' })).toHaveAttribute(
      'href',
      'https://usd.goodloop.si',
    );
    expect(within(workSection).getByRole('link', { name: 'xyzidea.com' })).toHaveAttribute(
      'href',
      'https://www.xyzidea.com',
    );
    expect(within(workSection).getByRole('link', { name: '未然界域' })).toHaveAttribute(
      'href',
      'https://cuspnow.com',
    );
    expect(within(workSection).getByRole('link', { name: 'DeepSeek Bot 新手指南' })).toHaveAttribute(
      'href',
      'https://goodloop.si',
    );
    expect(within(workSection).queryByText('github.com/AdgaiWalker/dsh-id')).toBeNull();
    expect(within(workSection).getByText('开源小工具（7）')).toBeInTheDocument();
    expect(within(workSection).getByRole('link', { name: 'dsh-id' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/dsh-id',
    );
    expect(within(workSection).getByRole('link', { name: 'poteto-lens' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/poteto-lens',
    );
    expect(document.querySelector('.home-figure')).toBeNull();

    const onlineSection = screen.getByRole('region', { name: '在线' });
    expect(within(onlineSection).getByRole('link', { name: /^X\b/ })).toHaveAttribute(
      'href',
      'https://x.com/praxiswalker',
    );
    expect(within(onlineSection).getByRole('button', { name: /微信.*wrjy2049/ })).toBeInTheDocument();
    expect(within(onlineSection).getByText('praxiswalker@outlook.com')).toBeInTheDocument();
  });

  it('首页不再放置回邮卡', () => {
    renderHome();
    expect(screen.queryByRole('button', { name: '寄出' })).toBeNull();
  });

  it('文章区块默认只露最新 8 篇，点展开按钮原地显示其余全部文章', async () => {
    const user = userEvent.setup();
    renderHome();
    const essaysTotal = getBrowseItems().filter(
      (item) => item.type !== 'project' && item.type !== 'idea',
    ).length;
    const section = screen.getByRole('region', { name: '文章' });
    expect(within(section).getAllByRole('listitem')).toHaveLength(Math.min(8, essaysTotal));
    const expand = within(section).getByRole('button', {
      name: `展开其余 ${essaysTotal - 8} 篇`,
    });
    await user.click(expand);
    expect(within(section).getAllByRole('listitem')).toHaveLength(essaysTotal);
  });

  it('里程碑修订文章按活跃度排在前面，并展示有效日期与修订标记', () => {
    renderHome();
    const expected = getBrowseItems()
      .filter((item) => item.type !== 'project' && item.type !== 'idea')
      .sort(comparePostsByActivityDesc);
    const section = screen.getByRole('region', { name: '文章' });
    const listItems = within(section).getAllByRole('listitem');
    expect(within(listItems[0]!).getByRole('link')).toHaveAttribute('href', `/posts/${expected[0]!.slug}`);
    const hrefs = listItems.map((li) => within(li).getByRole('link').getAttribute('href'));
    const idxRevised = hrefs.indexOf('/posts/2026-11-19');
    const idxNewerFirst = hrefs.indexOf('/posts/bot-physical-body');
    expect(idxRevised).toBeGreaterThanOrEqual(0);
    expect(idxNewerFirst).toBeGreaterThan(idxRevised);
    const revisedItem = listItems[idxRevised]!;
    expect(within(revisedItem).getByText('修订')).toHaveAttribute(
      'title',
      '首发 2026-11-19 · 修订 2026-12-01',
    );
    expect(within(revisedItem).getByText(/12\.01/)).toBeInTheDocument();
  });
});
