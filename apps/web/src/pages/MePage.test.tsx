import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { applyLiveContentIndex, getAllItems, resetContentIndexToStatic } from '../content';
import { MePage } from './MePage';

afterEach(() => {
  resetContentIndexToStatic();
});

describe('MePage 关于我', () => {
  it('写状态与三站分工、恢复老站装备/基建入口，不引用 citable:false 的私密细节，不含头像', () => {
    render(
      <MemoryRouter>
        <MePage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1, name: '关于我' })).toBeInTheDocument();
    expect(screen.getByText(/空乘专业给了我时间，马哲给了我方法/)).toBeInTheDocument();
    expect(screen.getByText(/我是个 AI 实践主义者/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '物理 Bot' })).toHaveAttribute(
      'href',
      '/posts/bot-physical-body',
    );
    expect(screen.getByRole('link', { name: '生产力装备' })).toHaveAttribute(
      'href',
      '/posts/dora-gear',
    );
    expect(screen.getByRole('link', { name: 'DIYBOT 探索' })).toHaveAttribute(
      'href',
      '/posts/idea-cocreate',
    );
    expect(screen.getByRole('heading', { name: '我做的事' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '我做过的事' })).toBeInTheDocument();
    expect(screen.getByText(/我致力于探索如何把人的注意力从重复步骤里解放出来/)).toBeInTheDocument();
    expect(screen.getByText(/目前先暂停，等 token 便宜得像水电一样再重启/)).toBeInTheDocument();
    expect(screen.getByText(/把数据与控制权留给用户的 AI 基建/)).toBeInTheDocument();
    expect(screen.getByText(/2026 年 12 月，把此前零散的折腾收敛成/)).toBeInTheDocument();
    expect(screen.getByText(/2025 年 8 月底/)).toBeInTheDocument();
    expect(screen.getByText(/一直支持我的家人，引我入门的秋芝，带我成长的海哥/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '未然界域' })).toHaveAttribute(
      'href',
      'https://cuspnow.com',
    );
    expect(screen.getByRole('link', { name: 'Goodloop' })).toHaveAttribute(
      'href',
      'https://goodloop.si',
    );
    expect(screen.getByRole('link', { name: 'OwnLine' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/VPN-OwnLine',
    );
    expect(screen.getByRole('link', { name: 'Minimal UX' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/minimal-ux-motion-guard',
    );
    expect(screen.getByRole('link', { name: '今日新词' })).toHaveAttribute(
      'href',
      'https://usd.goodloop.si',
    );
    expect(screen.getByRole('link', { name: 'poteto-lens' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker/poteto-lens',
    );
    expect(screen.getByRole('link', { name: 'Ferry（渡轮）' })).toHaveAttribute(
      'href',
      '/posts/ferry-theory',
    );
    expect(screen.getByRole('link', { name: 'DoraZoom' })).toHaveAttribute('href', '/posts/dorazoom');
    expect(screen.queryByText('dsh-mail')).toBeNull();
    expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/AdgaiWalker',
    );
    expect(screen.queryByText(/眼睛不过关/)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('A05 回归：dorazoom 从实时公开索引撤回或 readable:false 时，关于页零 /posts/dorazoom 并降级为外链', () => {
    const baseline = getAllItems();
    applyLiveContentIndex(baseline.filter((item) => item.slug !== 'dorazoom'));
    const { container, unmount } = render(
      <MemoryRouter>
        <MePage />
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('a[href="/posts/dorazoom"]')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'DoraZoom' })).toHaveAttribute(
      'href',
      'https://dorazoom.goodloop.si/',
    );
    unmount();

    applyLiveContentIndex(
      baseline.map((item) =>
        item.slug === 'dorazoom' || item.slug === 'bot-physical-body'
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
    const second = render(
      <MemoryRouter>
        <MePage />
      </MemoryRouter>,
    );
    expect(second.container.querySelectorAll('a[href="/posts/dorazoom"]')).toHaveLength(0);
    expect(second.container.querySelectorAll('a[href="/posts/bot-physical-body"]')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'DoraZoom' })).toHaveAttribute(
      'href',
      'https://dorazoom.goodloop.si/',
    );
    expect(screen.getByText(/物理 Bot/)).toBeInTheDocument();
  });
});
