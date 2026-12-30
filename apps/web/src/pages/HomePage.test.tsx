import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { comparePostsByActivityDesc } from '@walker/shared/content';
import { applyLiveContentIndex, getAllItems, getBrowseItems, resetContentIndexToStatic } from '../content';
import { WEB_ROUTES } from '../shared/routes';
import { HomePage } from './HomePage';

afterEach(() => {
  resetContentIndexToStatic();
});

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
    expect(screen.getByText(/05 年生，黑河学院 24 级艺术生，用知识的 AI 实践主义者/)).toBeInTheDocument();
    expect(screen.queryByText(/Walker 是我给自己的状态/)).toBeNull();
    expect(screen.getByText(/我致力于探索并搭建普通人用得上的 AI 基建、工具与实践，帮人花更少的注意力，去做自己真正感兴趣、也面向未来的事/)).toBeInTheDocument();
    expect(screen.getByText(/吃美食、和 Bot 合伙搞算力、模型、存数据与 AI 教程，也做产品出海、探索 Web3 与未来/)).toBeInTheDocument();
    expect(screen.getByText(/记下人生余下 29 年/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '更多关于我' })).toHaveAttribute('href', WEB_ROUTES.me);
    expect(screen.getByRole('link', { name: '我的工作室' })).toHaveAttribute('href', 'https://cuspnow.com');
    for (const label of ['作品', '文章', '在线']) {
      expect(screen.getByRole('heading', { level: 2, name: label })).toBeInTheDocument();
    }
    const postsSection = screen.getByRole('region', { name: '文章' });
    expect(within(postsSection).getByRole('link', { name: '全部' })).toHaveAttribute(
      'href',
      WEB_ROUTES.browse,
    );
    expect(within(postsSection).getByText('先读')).toBeInTheDocument();
    expect(within(postsSection).getByRole('link', { name: '未来在来了' })).toHaveAttribute(
      'href',
      '/posts/future-already-here',
    );
    expect(within(postsSection).getByRole('link', { name: '我的畏惧，也是动力' })).toHaveAttribute(
      'href',
      '/posts/fear-as-fuel',
    );
    expect(within(postsSection).getByRole('link', { name: '设计为人与内容搭桥' })).toHaveAttribute(
      'href',
      '/posts/design-for-people',
    );
    expect(within(postsSection).getByRole('link', { name: '我每个月在 AI 模型上的花销，不到正常价格的三分之一' })).toHaveAttribute(
      'href',
      '/posts/ai-low-cost-access',
    );
    expect(within(postsSection).getByRole('link', { name: '我的生产力装备：选装备三步法与实测清单' })).toHaveAttribute(
      'href',
      '/posts/dora-gear',
    );
  });

  it('作品区默认展示 4 项核心作品，其余收进更多作品折叠栏且私有仓不挂外链；在线区包含 X、微信与新邮箱', () => {
    renderHome();
    const workSection = screen.getByRole('region', { name: '作品' });
    expect(document.getElementById('work')).toBe(workSection);
    const makeAnchor = document.getElementById('make');
    expect(makeAnchor).not.toBeNull();
    expect(makeAnchor).toHaveAttribute('aria-hidden', 'true');
    expect(workSection.contains(makeAnchor)).toBe(true);
    const defaultList = workSection.querySelector(':scope > .work-list')!;
    const defaultTitles = Array.from(defaultList.querySelectorAll('.work-title')).map((el) => el.textContent);
    expect(defaultTitles).toEqual(['Goodloop', 'DoraZoom', 'OwnLine', 'Minimal UX']);
    expect(within(workSection).getByRole('link', { name: 'Goodloop' })).toHaveAttribute(
      'href',
      'https://goodloop.si',
    );
    expect(within(workSection).getByRole('link', { name: 'DoraZoom' })).toHaveAttribute(
      'href',
      '/posts/dorazoom',
    );
    expect(within(workSection).getByRole('link', { name: 'OwnLine' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/VPN-OwnLine',
    );
    expect(within(workSection).getByRole('link', { name: 'Minimal UX' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
    );
    expect(within(workSection).queryByRole('link', { name: '未然界域' })).toBeNull();
    expect(within(workSection).queryByText('github.com/AdgaiWalker/dsh-id')).toBeNull();
    expect(within(workSection).getByText('更多作品（9）')).toBeInTheDocument();
    expect(within(workSection).getByRole('link', { name: 'DoraVoice' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/Doravoice',
    );
    expect(within(workSection).getByRole('link', { name: '今日新词' })).toHaveAttribute(
      'href',
      'https://usd.goodloop.si',
    );
    expect(within(workSection).getByRole('link', { name: 'xyzidea.com' })).toHaveAttribute(
      'href',
      'https://www.xyzidea.com',
    );
    expect(within(workSection).getByRole('link', { name: 'dsh-id' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/dsh-id',
    );
    expect(within(workSection).getByText('dsh-mail')).toBeInTheDocument();
    expect(within(workSection).queryByRole('link', { name: 'dsh-mail' })).toBeNull();
    expect(within(workSection).getByRole('link', { name: 'poteto-lens' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/poteto-lens',
    );
    expect(within(workSection).getByRole('link', { name: 'Ferry（渡轮）' })).toHaveAttribute(
      'href',
      '/posts/ferry-theory',
    );
    expect(document.querySelector('.home-figure')).toBeNull();

    const onlineSection = screen.getByRole('region', { name: '在线' });
    expect(within(onlineSection).getByRole('link', { name: /^X\b/ })).toHaveAttribute(
      'href',
      'https://x.com/praxiswalker',
    );
    expect(within(onlineSection).getByRole('link', { name: /抖音.*哆啦 · 84614099736/ })).toHaveAttribute(
      'href',
      'https://www.douyin.com/user/MS4wLjABAAAAtFiVHUkHYOtLfF8ZN6Qdt8j-c4KFVjLN9IpeGuFIestUokW7AGwwTLrHX-PJf6oI',
    );
    expect(within(onlineSection).getByRole('link', { name: /小红书.*叫我哆啦 · 18938448161/ })).toHaveAttribute(
      'href',
      'https://www.xiaohongshu.com/user/profile/689dd905000000001802921e',
    );
    expect(within(onlineSection).getByRole('button', { name: /微信.*wrjy2049/ })).toBeInTheDocument();
    expect(within(onlineSection).getByText('praxiswalker@outlook.com')).toBeInTheDocument();
  });

  it('首页不再放置回邮卡', () => {
    renderHome();
    expect(screen.queryByRole('button', { name: '寄出' })).toBeNull();
  });

  it('文章区块默认只露最新 8 篇，排除 idea-cocreate 资源页，点展开按钮原地显示其余全部文章', async () => {
    const user = userEvent.setup();
    renderHome();
    const essaysTotal = getBrowseItems().filter(
      (item) => item.type !== 'project' && item.type !== 'idea' && item.slug !== 'idea-cocreate',
    ).length;
    const section = screen.getByRole('region', { name: '文章' });
    expect(within(section).getAllByRole('listitem')).toHaveLength(Math.min(8, essaysTotal));
    expect(section.querySelectorAll('a[href="/posts/idea-cocreate"]')).toHaveLength(0);
    const expand = within(section).getByRole('button', {
      name: `展开其余 ${essaysTotal - 8} 篇`,
    });
    await user.click(expand);
    expect(within(section).getAllByRole('listitem')).toHaveLength(essaysTotal);
    expect(section.querySelectorAll('a[href="/posts/idea-cocreate"]')).toHaveLength(0);
  });

  it('里程碑修订文章按活跃度排在前面，并展示有效日期与修订标记', () => {
    renderHome();
    const expected = getBrowseItems()
      .filter((item) => item.type !== 'project' && item.type !== 'idea' && item.slug !== 'idea-cocreate')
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

  it('A05 回归：dorazoom 从实时公开索引撤回或 readable:false 时，首页零 /posts/dorazoom 并降级为外链', () => {
    const baseline = getAllItems();
    applyLiveContentIndex(baseline.filter((item) => item.slug !== 'dorazoom'));
    const { container, unmount } = renderHome();
    expect(container.querySelectorAll('a[href="/posts/dorazoom"]')).toHaveLength(0);
    const workSection = screen.getByRole('region', { name: '作品' });
    expect(within(workSection).getByRole('link', { name: 'DoraZoom' })).toHaveAttribute(
      'href',
      'https://dorazoom.goodloop.si/',
    );
    unmount();

    applyLiveContentIndex(
      baseline.map((item) =>
        item.slug === 'dorazoom'
          ? {
              ...item,
              aiUsePolicy: {
                ...(item.aiUsePolicy ?? {
                  level: 'AI-0',
                  citable: false,
                  actionable: false,
                  reason: 'withdrawn',
                }),
                readable: false,
              },
            }
          : item,
      ),
    );
    const second = renderHome();
    expect(second.container.querySelectorAll('a[href="/posts/dorazoom"]')).toHaveLength(0);
    const workSection2 = screen.getByRole('region', { name: '作品' });
    expect(within(workSection2).getByRole('link', { name: 'DoraZoom' })).toHaveAttribute(
      'href',
      'https://dorazoom.goodloop.si/',
    );
  });

  it('A05 回归：先读条目撤回、不可读或缺失 visibility 时从先读列表剔除；全部不可读时隐藏整个先读组', () => {
    const baseline = getAllItems();
    const starterSlugs = new Set([
      'future-already-here',
      'fear-as-fuel',
      'design-for-people',
      'ai-low-cost-access',
      'dora-gear',
    ]);

    // 单个缺失 visibility + 单个 readable: false
    applyLiveContentIndex(
      baseline.map((item) => {
        if (item.slug === 'future-already-here') {
          return { ...item, visibility: undefined as unknown as string };
        }
        if (item.slug === 'fear-as-fuel') {
          return {
            ...item,
            aiUsePolicy: {
              ...(item.aiUsePolicy ?? {
                level: 'AI-0',
                citable: false,
                actionable: false,
                reason: 'withdrawn',
              }),
              readable: false,
            },
          };
        }
        return item;
      }),
    );
    const partial = renderHome();
    const postsSection = screen.getByRole('region', { name: '文章' });
    expect(within(postsSection).getByText('先读')).toBeInTheDocument();
    expect(partial.container.querySelectorAll('a[href="/posts/future-already-here"]')).toHaveLength(0);
    expect(partial.container.querySelectorAll('a[href="/posts/fear-as-fuel"]')).toHaveLength(0);
    expect(within(postsSection).getByRole('link', { name: '设计为人与内容搭桥' })).toHaveAttribute(
      'href',
      '/posts/design-for-people',
    );
    expect(within(postsSection).getByRole('link', { name: '我每个月在 AI 模型上的花销，不到正常价格的三分之一' })).toHaveAttribute(
      'href',
      '/posts/ai-low-cost-access',
    );
    expect(within(postsSection).getByRole('link', { name: '我的生产力装备：选装备三步法与实测清单' })).toHaveAttribute(
      'href',
      '/posts/dora-gear',
    );
    partial.unmount();

    // 全部先读文章撤回
    applyLiveContentIndex(baseline.filter((item) => !starterSlugs.has(item.slug)));
    const empty = renderHome();
    const postsSection2 = screen.getByRole('region', { name: '文章' });
    expect(within(postsSection2).queryByText('先读')).toBeNull();
    for (const slug of starterSlugs) {
      expect(empty.container.querySelectorAll(`a[href="/posts/${slug}"]`)).toHaveLength(0);
    }
  });
});
