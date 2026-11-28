import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityCounts, ActivityEvent, ActivityPage } from '@walker/shared';
import { ActivityStreamPanel } from './ActivityStreamPanel';
import { RunListPage } from './RunListPage';

const { useActivityCountsMock, useActivityMock } = vi.hoisted(() => ({
  useActivityCountsMock: vi.fn(),
  useActivityMock: vi.fn(),
}));

vi.mock('../../api/queries', () => ({
  useActivityCounts: useActivityCountsMock,
  useActivity: useActivityMock,
}));

function event(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    key: 'visitor:1',
    ts: '2026-11-28T10:00:00.000Z',
    kind: 'visitor',
    severity: 'info',
    title: '这篇文章怎么实践？',
    detail: '1 轮 · design-principles',
    provenance: { kind: 'visitor', id: '1', ref: null },
    ...overrides,
  };
}

function page(overrides: Partial<ActivityPage> = {}): ActivityPage {
  return { events: [], sourceLimit: 30, next: null, ...overrides };
}

function counts(overrides: Partial<ActivityCounts> = {}): ActivityCounts {
  return {
    feedbackActionable: 0,
    answersDegraded: 0,
    runsFailed: 0,
    releaseWorkingAhead: null,
    ...overrides,
  };
}

function renderPanel(initialEntry = '/records') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ActivityStreamPanel />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderPage(initialEntry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <RunListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mockQueries(input: {
  counts?: Partial<ActivityCounts>;
  events?: ActivityEvent[];
  next?: string | null;
} = {}) {
  useActivityCountsMock.mockReturnValue({
    data: counts(input.counts),
    dataUpdatedAt: Date.now(),
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
  useActivityMock.mockReturnValue({
    data: page({ events: input.events ?? [], next: input.next ?? null }),
    dataUpdatedAt: Date.now(),
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
}

describe('ActivityStreamPanel（访客与读者反馈流）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueries();
  });

  it('四个计数卡片如实显示：null 是「—」，0 就是 0', () => {
    mockQueries({
      counts: {
        feedbackActionable: 3,
        answersDegraded: 2,
        runsFailed: 0,
        releaseWorkingAhead: null,
      },
    });
    renderPanel();
    expect(screen.getByRole('button', { name: /待跟进反馈（30 天）：3/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /降级回答（7 天）：2/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /失败回答（7 天）：0/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /未发布改动：待核对/ })).toBeDefined();
  });

  it('访客行链到会话详情，读者反馈行直达对应文章编辑页', () => {
    mockQueries({
      events: [
        event({
          key: 'visitor:c1',
          kind: 'visitor',
          severity: 'error',
          title: '为什么打不开？',
          detail: '3 轮 · post-a',
          provenance: { kind: 'visitor', id: 'c1', ref: null },
        }),
        event({
          key: 'feedback:f1',
          kind: 'feedback',
          severity: 'warn',
          title: '已过时 · dora-gear：价格变了',
          detail: 'post-detail',
          provenance: { kind: 'feedback', id: 'f1', ref: 'dora-gear' },
        }),
      ],
    });
    renderPanel();

    const visitorLink = screen.getByRole('link', { name: /异常/ }) as HTMLAnchorElement;
    expect(visitorLink.getAttribute('href')).toContain('/records/conversations/c1');

    const editLink = screen.getByRole('link', { name: /去改文章/ }) as HTMLAnchorElement;
    expect(editLink.getAttribute('href')).toContain('/content/dora-gear');
  });

  it('搜空词行显示「搜空词」徽章并提供「去写这篇」预填链接', () => {
    mockQueries({
      events: [
        event({
          key: 'search:s1',
          kind: 'search',
          severity: 'warn',
          title: '搜索无结果：「本地部署」',
          detail: '站内搜索 0 命中',
          provenance: { kind: 'search', id: 's1', ref: '本地部署' },
        }),
      ],
    });
    renderPanel();
    expect(screen.getAllByText('搜空词').length).toBeGreaterThanOrEqual(2);
    const writeLink = screen.getByRole('link', { name: /去写这篇/ }) as HTMLAnchorElement;
    expect(writeLink.getAttribute('href')).toBe('/content?newTitle=%E6%9C%AC%E5%9C%B0%E9%83%A8%E7%BD%B2');
  });

  it('类型筛选进 URL（可分享）：点「读者反馈」后以 kind=feedback 重新拉取', () => {
    renderPanel('/records');
    expect(useActivityMock.mock.calls.at(-1)?.[0]).toMatchObject({ kinds: '' });
    fireEvent.click(screen.getByRole('button', { name: '读者反馈' }));
    expect(useActivityMock.mock.calls.at(-1)?.[0]).toMatchObject({ kinds: 'feedback', before: null });
  });

  it('旧链接 ?tab=visitors 映射为 kind=visitor 筛选', async () => {
    renderPage('/records?tab=visitors');
    await waitFor(() => expect(useActivityMock.mock.calls.at(-1)?.[0]).toMatchObject({ kinds: 'visitor' }), {
      timeout: 2_000,
    });
  });

  it('空结果区分「筛完为空」与「本来就没有」', () => {
    renderPanel('/records');
    expect(screen.getByText('暂无访客或反馈记录')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '读者反馈' }));
    expect(screen.getByText('该类型暂无记录')).toBeDefined();
  });

  it('翻更早传时间游标，回到最新清掉它', () => {
    mockQueries({ next: '2026-10-11T00:00:00.000Z' });
    renderPanel('/records');
    fireEvent.click(screen.getByRole('button', { name: /加载更早/ }));
    expect(useActivityMock.mock.calls.at(-1)?.[0]).toMatchObject({ before: '2026-10-11T00:00:00.000Z' });
    fireEvent.click(screen.getByRole('button', { name: /回到最新/ }));
    expect(useActivityMock.mock.calls.at(-1)?.[0]).toMatchObject({ before: null });
  });
});
