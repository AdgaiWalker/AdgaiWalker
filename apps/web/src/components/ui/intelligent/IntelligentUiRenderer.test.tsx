import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IntelligentUiBlock } from '@walker/shared/assistant';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { IntelligentUiRenderer } from './IntelligentUiRenderer';

const SAMPLE_BLOCK: IntelligentUiBlock = {
  id: 'gear-interactive',
  version: 1,
  title: '实测选购工作台',
  initialState: { budget: '3k', needBattery: false },
  root: {
    type: 'stack',
    gap: 'md',
    children: [
      {
        type: 'choice',
        stateKey: 'budget',
        label: '预算档位',
        options: [
          { value: '3k', label: '约 3000 元' },
          { value: 'low', label: '极省配屏' },
        ],
      },
      {
        type: 'toggle',
        stateKey: 'needBattery',
        label: '需要外带充电宝',
      },
      {
        type: 'card',
        title: '当前档位：{{budget}}',
        when: { key: 'budget', eq: '3k' },
        children: [
          { type: 'stat', label: '主力组合', value: 'M1 Pro + 京东 280 元便携屏' },
          { type: 'cite', slug: 'dora-gear', title: '我的生产力装备' },
        ],
      },
      {
        type: 'text',
        text: '18W 便携屏可由 M1 Pro 直连点亮，无需额外充电宝。',
        when: { key: 'budget', eq: 'low' },
      },
      {
        type: 'text',
        text: '已开启充电宝提示',
        when: { key: 'needBattery', truthy: true },
      },
      {
        type: 'checklist',
        title: '验机清单',
        items: [
          { id: 'watt', label: '确认屏幕供电功率 ≤ 18W' },
          { id: 'res', label: '1080P 小屏足够，不必盲追 2K' },
        ],
      },
      {
        type: 'copy',
        label: '验机问卖家',
        text: '请问这台便携屏单线供电功率是多少瓦？',
      },
      {
        type: 'tabs',
        tabs: [
          { id: 'jd', label: '京东 280 元', children: [{ type: 'badge', text: '推荐主力', tone: 'ok' }] },
          { id: 'xy', label: '闲鱼 350 元', children: [{ type: 'badge', text: '踩坑避雷', tone: 'warn' }] },
        ],
      },
    ],
  },
};

describe('IntelligentUiRenderer', () => {
  it('handles reactive choice, toggle, when, interpolation, checklist helpPrompt, tabs, and copy', async () => {
    const onAsk = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(
      <MemoryRouter>
        <IntelligentUiRenderer block={SAMPLE_BLOCK} onAsk={onAsk} />
      </MemoryRouter>,
    );

    expect(screen.getByText('当前档位：3k')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '我的生产力装备' })).toHaveAttribute('href', '/posts/dora-gear');
    expect(screen.queryByText('已开启充电宝提示')).toBeNull();

    // choice 切换触发 when 显隐切换
    await user.click(screen.getByRole('button', { name: '极省配屏' }));
    expect(screen.queryByText('当前档位：3k')).toBeNull();
    expect(screen.getByText('18W 便携屏可由 M1 Pro 直连点亮，无需额外充电宝。')).toBeInTheDocument();

    // toggle 切换触发条件文案
    await user.click(screen.getByLabelText('需要外带充电宝'));
    expect(screen.getByText('已开启充电宝提示')).toBeInTheDocument();

    // checklist 勾选进度 + 「卡在这步」回调
    expect(screen.getByText('0/2')).toBeInTheDocument();
    await user.click(screen.getByLabelText('确认屏幕供电功率 ≤ 18W'));
    expect(screen.getByText('1/2')).toBeInTheDocument();
    const helpButtons = screen.getAllByRole('button', { name: '卡在这步' });
    await user.click(helpButtons[1]!);
    expect(onAsk).toHaveBeenCalledWith('我在这一步卡住了：1080P 小屏足够，不必盲追 2K');

    // tabs 切换
    await user.click(screen.getByRole('tab', { name: '闲鱼 350 元' }));
    expect(screen.getByText('踩坑避雷')).toBeInTheDocument();

    // copy 复制（用 fireEvent 避免 userEvent.setup 覆盖 navigator.clipboard）
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('请问这台便携屏单线供电功率是多少瓦？'));
  });
});
