import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  compileIntelligentJsx,
  type IntelligentUiBlock,
  type IntelligentUiBlockV2,
} from '@walker/shared/assistant';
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

  it('renders comprehension widgets: diagram, calculator, compare, steps, and bars', async () => {
    const onAsk = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });

    const compBlock: IntelligentUiBlock = {
      id: 'comp-widgets',
      version: 1,
      root: {
        type: 'stack',
        gap: 'md',
        children: [
          {
            type: 'diagram',
            layout: 'layers',
            title: '个人 Bot 三层栈',
            nodes: [
              { id: 'base', label: '底座', sublabel: '本地数据与密钥', detail: '所有资产留在自己电脑。', slug: 'dora-gear', title: '我的生产力装备' },
              { id: 'core', label: '内核', sublabel: '模型 + Harness', detail: '负责调度与执行。', askPrompt: '内核怎么搭？' },
            ],
            edges: [{ from: 'base', to: 'core', label: '支撑' }],
          },
          {
            type: 'calculator',
            title: '3000 元装备预算器',
            unit: '¥',
            budget: { label: '预算上限', min: 1000, max: 5000, step: 100, defaultValue: 3000 },
            items: [
              { id: 'mac', label: '二手 M1 Pro', price: 2800, defaultSelected: true },
              { id: 'scr', label: '便携屏', price: 280, defaultSelected: true },
            ],
            presets: [{ label: '只要主机', budget: 3000, selected: ['mac'] }],
          },
          {
            type: 'compare',
            title: '路线对比',
            options: [
              { id: 'a', name: '方案 A', badge: '推荐' },
              { id: 'b', name: '方案 B' },
            ],
            criteria: [
              { label: '成本', values: [{ text: '低', score: 5, highlight: true }, { text: '高', score: 2 }] },
            ],
          },
          {
            type: 'steps',
            title: '入门路线',
            steps: [
              { id: 's1', title: '选小场景', summary: '先挑一个高频小痛点。', command: 'echo start', pitfall: '别一上来做大系统' },
              { id: 's2', title: '留底复盘', summary: '把验证过的步骤存成 Skill。' },
            ],
          },
          {
            type: 'bars',
            title: '月开销对比',
            unit: '元',
            items: [
              { label: '原价订阅', value: 150, tone: 'warn' },
              { label: '优化后', value: 45, tone: 'ok' },
            ],
          },
        ],
      },
    };

    render(
      <MemoryRouter>
        <IntelligentUiRenderer block={compBlock} onAsk={onAsk} />
      </MemoryRouter>,
    );

    // diagram 点击切换详情并支持追问
    expect(screen.getByText('所有资产留在自己电脑。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /02.*内核/ }));
    expect(screen.getByText('负责调度与执行。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '展开追问' }));
    expect(onAsk).toHaveBeenCalledWith('内核怎么搭？');

    // calculator 初始 ¥3,080 超出 ¥80，切换预设后变为余量 ¥200
    expect(screen.getByText('超出 ¥80')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '只要主机' }));
    expect(screen.getByText('余量 ¥200')).toBeInTheDocument();

    // compare 渲染
    expect(screen.getByText('方案 A')).toBeInTheDocument();
    expect(screen.getByText('方案 B')).toBeInTheDocument();

    // steps 复制命令 + 完成下一步
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('echo start'));
    expect(screen.getByText(/别一上来做大系统/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '完成并看下一步' }));
    expect(screen.getByText('已完成 1/2')).toBeInTheDocument();
    expect(screen.getByText('把验证过的步骤存成 Skill。')).toBeInTheDocument();

    // bars 渲染
    expect(screen.getByText('150元')).toBeInTheDocument();
    expect(screen.getByText('45元')).toBeInTheDocument();
  });

  it('renders IntelligentJsxRuntime v2, preserves user state across streaming revisions, and gates host actions while streaming', async () => {
    const onAsk = vi.fn();
    const user = userEvent.setup();
    const citable = new Map([['dora-gear', '我的生产力装备']]);

    const partialSrc = [
      'const [budget, setBudget] = useState(3000)',
      'const [withScreen, setWithScreen] = useState(true)',
      'const total = 2800 + (withScreen ? 280 : 0)',
      'const remain = budget - total',
      '<Stack gap="md">',
      '  <Metric label="差额" value={remain >= 0 ? `余量 ¥${fmt(remain)}` : `超出 ¥${fmt(abs(remain))}`} />',
      '  <Slider label="预算" min={2000} max={5000} step={100} value={budget} unit="¥" onChange={setBudget} />',
      '  <Checkbox label="便携屏" checked={withScreen} onChange={setWithScreen} />',
      '  <Button label="追问方案" onClick={() => ask("怎么选？")} />',
      '  <Cite slug="dora-gear" />',
      '</Stack>',
    ].join('\n');

    const compiledV2 = compileIntelligentJsx(partialSrc, { citableTitles: citable })!;
    const streamingBlock: IntelligentUiBlockV2 = {
      id: 'iui-1',
      version: 2,
      revision: 1,
      streaming: true,
      program: compiledV2.program,
    };

    const { rerender } = render(
      <MemoryRouter>
        <IntelligentUiRenderer block={streamingBlock} onAsk={onAsk} />
      </MemoryRouter>,
    );

    expect(screen.getByText('实时生成 · 已可交互')).toBeInTheDocument();
    expect(screen.getByText('超出 ¥80')).toBeInTheDocument();
    // 流式期间 host 副作用禁用，本地状态立即可用
    expect(screen.getByRole('button', { name: '追问方案' })).toBeDisabled();
    await user.click(screen.getByLabelText('便携屏'));
    expect(screen.getByText('余量 ¥200')).toBeInTheDocument();

    // 模拟流式到达新 revision 且最终 done（streaming: false）：用户状态绝不重置
    const settledBlock: IntelligentUiBlockV2 = {
      id: 'iui-1',
      version: 2,
      revision: 2,
      streaming: false,
      program: compiledV2.program,
    };
    rerender(
      <MemoryRouter>
        <IntelligentUiRenderer block={settledBlock} onAsk={onAsk} />
      </MemoryRouter>,
    );

    expect(screen.queryByText('实时生成 · 已可交互')).toBeNull();
    expect(screen.getByText('余量 ¥200')).toBeInTheDocument();
    const askBtn = screen.getByRole('button', { name: '追问方案' });
    expect(askBtn).not.toBeDisabled();
    await user.click(askBtn);
    expect(onAsk).toHaveBeenCalledWith('怎么选？');
    expect(screen.getByRole('link', { name: '我的生产力装备' })).toHaveAttribute('href', '/posts/dora-gear');
  });
});
