import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearWebTelemetryForTest, getWebTelemetryEntries } from '../../lib/web-telemetry';
import { resetSearchBackendForTest } from '../../shared/search-backend';
import { OmniBarModal } from './OmniBarModal';

const { sendMock, stopMock, resetMock, useAssistantMock } = vi.hoisted(() => {
  const send = vi.fn();
  const stop = vi.fn();
  const reset = vi.fn();
  const useAssistant = vi.fn(() => ({
    messages: [] as unknown[],
    loading: false,
    streaming: false,
    error: null as string | null,
    generationConflict: false,
    activeMessageId: null,
    stopPending: false,
    send,
    stop,
    reset,
    restoreHistory: vi.fn(),
  }));
  return { sendMock: send, stopMock: stop, resetMock: reset, useAssistantMock: useAssistant };
});

vi.mock('../../hooks/useAssistant', () => ({ useAssistant: useAssistantMock }));

describe('OmniBarModal (⌘K 全局秒搜与原位 AI 无声降级)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWebTelemetryForTest();
    resetSearchBackendForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('输入关键词触发检索结果；无命中按 Enter 原位升级问小影，AI 报错时无声降级到站内文章与问页入口', async () => {
    useAssistantMock.mockReturnValue({
      messages: [{ role: 'user', text: '小电脑怎么散热' }],
      loading: false,
      streaming: false,
      error: '模型服务超时',
      generationConflict: false,
      activeMessageId: null,
      stopPending: false,
      send: sendMock,
      stop: stopMock,
      reset: resetMock,
      restoreHistory: vi.fn(),
    });

    const onClose = vi.fn();
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route index element={<OmniBarModal open onClose={onClose} />} />
          <Route path="/posts/:slug" element={<div>POST</div>} />
        </Routes>
      </MemoryRouter>,
    );

    const box = screen.getByRole('searchbox', { name: '站内搜索' });
    fireEvent.change(box, { target: { value: '烧烤架散热' } });
    expect(await screen.findByRole('link', { name: /我的生产力装备/ })).toBeInTheDocument();

    fireEvent.change(box, { target: { value: '外星人量子飞船怎么修理' } });
    await waitFor(() => expect(screen.getByText('没有匹配结果')).toBeInTheDocument());

    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendMock).toHaveBeenCalledWith('外星人量子飞船怎么修理');
    expect(getWebTelemetryEntries().some((e) => e.event === 'web.omnibar_escalated_to_ai')).toBe(true);

    // AI 报错时不出现红字报警，展示站内相关文章与 /tools 兜底出口
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('link', { name: '去问页拆解 →' })).toHaveAttribute(
      'href',
      expect.stringContaining('/tools?q='),
    );
    expect(getWebTelemetryEntries().some((e) => e.event === 'web.ai_graceful_degraded' && e.props.surface === 'omnibar')).toBe(true);
  });
});
