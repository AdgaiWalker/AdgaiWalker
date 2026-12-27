import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { assistantStreamEventId } from '@walker/shared/assistant';
import { publicApi } from '../../api/public-api';
import { encodeSseFrames, makeAssistantStreamSse } from '../../test/sse-mock';
import { ArticleAssistantPanel } from './ArticleAssistantPanel';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

function manifestResponse(available = true, aiEnabled = true) {
  return new Response(JSON.stringify({
    placementKey: 'post-detail',
    scopeSlug: 'post-a',
    label: '文章详情',
    available,
    aiEnabled,
    generation: available ? 3 : null,
    defaultMemberKey: available ? 'public-member-a' : null,
    members: available ? [
      { key: 'public-member-a', name: '小影', revision: 2, isDefault: true },
      { key: 'public-member-b', name: '观察者', revision: 1, isDefault: false },
    ] : [],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function historyResponse(messages: unknown[] = [], conversationId: string | null = null) {
  return new Response(JSON.stringify({
    conversationId, placementKey: 'post-detail', scopeSlug: 'post-a', deploymentGeneration: 3, messages,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('ArticleAssistantPanel', () => {
  it('默认隐形无多余介绍横幅：仅拉取位置清单与历史，且不暴露 AI 未开启文案', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/assistant/conversations/') ? historyResponse() : manifestResponse(false));
    vi.stubGlobal('fetch', fetcher);

    render(<MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/assistant/placements/post-detail/post-a'))).toBe(true);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/assistant/events'))).toBe(true);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/assistant/stream'))).toBe(false);
    expect(screen.queryByRole('complementary', { name: '助手介绍' })).not.toBeInTheDocument();
    expect(screen.queryByText(/AI 未开启/)).not.toBeInTheDocument();
  });

  it('用户点击示例后才发送，并绑定当前文章位置与公开消息上下文', async () => {
    const messageId = 'message-1234567890abcdef12345678';
    const postedBodies: Record<string, unknown>[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/assistant/placements/')) return manifestResponse(true);
      if (url.includes('/assistant/conversations/')) return historyResponse();
      if (url.endsWith('/assistant/stream')) {
        const posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
        postedBodies.push(posted);
        return makeAssistantStreamSse(['按文章里的步骤先做第一步。'], {
          requestId: String(posted.requestKey), messageId, attemptId: 'attempt-1234567890abcdef12345678',
          runId: 'run-123', answer: '按文章里的步骤先做第一步。', conversationId: 'conversation-post-a',
        });
      }
      if (url.endsWith(`/assistant/messages/${messageId}/ack`)) {
        return new Response(JSON.stringify({ acknowledged: true, duplicate: false }), { status: 201 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(publicApi.assistantPlacement('post-detail', 'post-a')).resolves.toMatchObject({ available: true });
    const user = userEvent.setup();
    render(<MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dora 是谁？' })).toBeEnabled());

    await user.click(screen.getByRole('button', { name: 'Dora 是谁？' }));
    expect(await screen.findByText('按文章里的步骤先做第一步。')).toBeInTheDocument();
    expect(postedBodies[0]).toMatchObject({
      placementKey: 'post-detail', scopeSlug: 'post-a', conversationId: null,
      memberKey: 'public-member-a', deploymentGeneration: 3,
    });
    await waitFor(() => expect(fetcher.mock.calls.some(([input]) => String(input).endsWith(`/assistant/messages/${messageId}/ack`))).toBe(true));
  });

  it('在刷新后恢复同一消息时间线并隐藏已退场的历史消息', async () => {
    const historyMessages: unknown[] = [
      { id: 'visitor-1', role: 'visitor', text: '之前的问题', delivery: 'ack', createdAt: '2026-09-24T00:00:00.000Z', member: null },
      { id: 'answer-1', role: 'assistant', text: '小影先前的回答', delivery: 'ack', createdAt: '2026-09-24T00:00:01.000Z', member: { name: '小影', revision: 2 } },
      { id: 'answer-hidden', role: 'assistant', text: '', delivery: 'unavailable', createdAt: '2026-09-24T00:00:02.000Z', member: null, hidden: true },
    ];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/assistant/placements/')) return manifestResponse(true);
      if (url.includes('/assistant/conversations/')) return historyResponse(historyMessages, 'conversation-post-a');
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const panel = () => <MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>;
    const first = render(panel());

    expect(await screen.findByText('小影先前的回答')).toBeInTheDocument();
    expect(screen.getByText('这条历史回答对应的成员已不在当前公开位置，内容已隐藏。')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '选择回答成员' })).not.toBeInTheDocument();

    first.unmount();
    render(panel());
    expect(await screen.findByText('小影先前的回答')).toBeInTheDocument();
  });

  it('AI 关闭时说明规则答复且不把公开成员当作模型调用目标', async () => {
    let postedBody: Record<string, unknown> | null = null;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/assistant/placements/')) return manifestResponse(true, false);
      if (url.includes('/assistant/conversations/')) return historyResponse();
      if (url.endsWith('/assistant/stream')) {
        postedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return makeAssistantStreamSse(['规则模式回答。'], {
          requestId: String(postedBody.requestKey), messageId: 'message-3234567890abcdef12345678',
          attemptId: 'attempt-3234567890abcdef12345678', answer: '规则模式回答。', aiUsedFlag: false, citations: [],
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(<MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Dora 是谁？' })).toBeEnabled());
    expect(screen.queryByRole('combobox', { name: '选择回答成员' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dora 是谁？' }));
    expect(await screen.findByText('规则模式回答。')).toBeInTheDocument();
    expect(postedBody).toMatchObject({ memberKey: null, deploymentGeneration: null });
  });

  it('显式停止时轮询到服务端确认后才显示已停止', async () => {
    const messageId = 'message-4234567890abcdef12345678';
    const attemptId = 'attempt-4234567890abcdef12345678';
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let stopCalls = 0;
    const historyMessages: unknown[] = [];
    const stopSpy = vi.spyOn(publicApi, 'stopAssistant').mockImplementation(async (placementKey, scopeSlug, requestedMessageId) => {
      stopCalls += 1;
      expect([placementKey, scopeSlug, requestedMessageId]).toEqual(['post-detail', 'post-a', messageId]);
      if (stopCalls === 1) return { state: 'PENDING', confirmed: false };
      const event = {
        version: 2, type: 'error', eventId: assistantStreamEventId(messageId, 2),
        requestId: 'stream-request', messageId, attemptId, runId: 'run-public', sequence: 2,
        code: 'user-stopped', message: '回答已停止。',
      };
      streamController?.enqueue(new TextEncoder().encode(encodeSseFrames([{ id: event.eventId, event: 'error', data: event }])));
      streamController?.close();
      historyMessages.push(
        { id: 'visitor-v14', role: 'visitor', text: 'Dora 是谁？', delivery: 'ack', createdAt: '2026-09-25T00:00:00.000Z', member: null },
        { id: messageId, role: 'assistant', text: '已经生成的一部分', delivery: 'partial', createdAt: '2026-09-25T00:00:01.000Z', member: { name: '小影', revision: 2 }, stopped: true },
      );
      return { state: 'CANCELLED', confirmed: true };
    });
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/assistant/placements/')) return manifestResponse(true);
      if (url.includes('/assistant/conversations/')) return historyResponse(historyMessages, 'conversation-post-a');
      if (url.endsWith('/assistant/stream')) {
        const requestId = String((JSON.parse(String(init?.body)) as Record<string, unknown>).requestKey);
        const source = encodeSseFrames([
          { id: assistantStreamEventId(messageId, 0), event: 'accepted', data: { version: 2, type: 'accepted', eventId: assistantStreamEventId(messageId, 0), requestId, messageId, attemptId, runId: null, sequence: 0 } },
          { id: assistantStreamEventId(messageId, 1), event: 'delta', data: { version: 2, type: 'delta', eventId: assistantStreamEventId(messageId, 1), requestId, messageId, attemptId, runId: 'run-public', sequence: 1, delta: '已经生成的一部分' } },
        ]);
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            controller.enqueue(new TextEncoder().encode(source));
          },
        }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    const view = render(<MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: 'Dora 是谁？' }));
    expect(await screen.findByText('已经生成的一部分')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(stopCalls).toBe(2));
    expect(await screen.findByText(/已停止/)).toBeInTheDocument();
    expect(stopSpy).toHaveBeenCalledTimes(2);
    view.unmount();
    render(<MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>);
    expect(await screen.findByText('已经生成的一部分')).toBeInTheDocument();
  });

  it('只发送白名单助手部件事件和安全 ID', async () => {
    const messageId = 'message-7234567890abcdef12345678';
    const recorded: Record<string, unknown>[] = [];
    vi.spyOn(publicApi, 'assistantInteraction').mockImplementation(async (event) => {
      recorded.push(event as unknown as Record<string, unknown>);
      return { recorded: true, duplicate: false };
    });
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/assistant/placements/')) return manifestResponse(true);
      if (url.includes('/assistant/conversations/')) return historyResponse();
      if (url.endsWith('/assistant/stream')) {
        const posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return makeAssistantStreamSse(['按这篇文章来理解。'], {
          requestId: String(posted.requestKey), messageId, attemptId: 'attempt-7234567890abcdef12345678',
          runId: 'run-public', answer: '按这篇文章来理解。', conversationId: 'conversation-post-a',
        });
      }
      if (url.endsWith(`/assistant/messages/${messageId}/ack`)) return new Response('{}', { status: 201 });
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(<MemoryRouter><ArticleAssistantPanel slug="post-a" /></MemoryRouter>);

    await user.click(await screen.findByRole('button', { name: '收起助手' }));
    await user.click(screen.getByRole('button', { name: '展开助手' }));
    await user.click(screen.getByRole('button', { name: 'Dora 是谁？' }));
    expect(await screen.findByText('按这篇文章来理解。')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '《post-a》' }));
    await user.click(screen.getByRole('button', { name: '回答有帮助' }));

    await waitFor(() => expect(recorded.map((event) => event.event)).toEqual(expect.arrayContaining([
      'expose', 'close', 'open', 'send', 'citation-click', 'feedback',
    ])));
    expect(recorded.find((event) => event.event === 'citation-click')).toMatchObject({ targetSlug: 'post-a', messageId });
    expect(recorded.every((event) => !('url' in event) && !('conversationId' in event))).toBe(true);
  });

  it('initialAsk 在清单与历史加载后只自动发送一次', async () => {
    const messageId = 'message-3234567890abcdef12345678';
    const postedBodies: Record<string, unknown>[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/assistant/placements/')) return manifestResponse(true);
      if (url.includes('/assistant/conversations/')) return historyResponse();
      if (url.includes('/assistant/events')) return new Response('{}', { status: 202 });
      if (url.endsWith('/assistant/stream')) {
        const posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
        postedBodies.push(posted);
        return makeAssistantStreamSse([], {
          requestId: String(posted.requestKey), messageId, attemptId: 'attempt-3234567890abcdef12345678',
          runId: 'run-init', answer: '先看文章里的这一步。', citations: [], conversationId: 'conversation-post-a',
        });
      }
      if (url.endsWith(`/assistant/messages/${messageId}/ack`)) {
        return new Response(JSON.stringify({ acknowledged: true, duplicate: false }), { status: 201 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);

    render(<MemoryRouter><ArticleAssistantPanel slug="post-a" initialAsk="这篇第二步怎么做" /></MemoryRouter>);

    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/assistant/stream'))).toHaveLength(1));
    expect(JSON.stringify(postedBodies[0])).toContain('这篇第二步怎么做');
    expect(await screen.findByText('先看文章里的这一步。')).toBeInTheDocument();
  });
});
