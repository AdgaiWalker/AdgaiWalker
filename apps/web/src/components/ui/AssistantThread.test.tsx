import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dualEntry } from '../../shared/dual-entry';
import { AssistantThread } from './AssistantThread';

describe('AssistantThread 引用与交互护栏', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('空态移除解释性副标题，发送按钮保持启用并在空提交时聚焦并提示', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onDraftChange = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <AssistantThread
          draft=""
          draftOk={false}
          loading={false}
          error={null}
          messages={[]}
          onDraftChange={onDraftChange}
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );

    expect(
      screen.queryByText(/关于 Dora、站内内容或学习路径，直接问/),
    ).not.toBeInTheDocument();

    const sendBtn = screen.getByRole('button', { name: '发送' });
    const textarea = screen.getByLabelText('问Walker 助手');
    expect(sendBtn).not.toBeDisabled();

    await user.click(sendBtn);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea);
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <AssistantThread
          draft="如何学习"
          draftOk={true}
          loading={false}
          error={null}
          messages={[]}
          onDraftChange={onDraftChange}
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('500ms IME 护栏在组词结束窗口内拦截误发 Enter', () => {
    let now = 3000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const onSubmit = vi.fn();
    render(
      <MemoryRouter>
        <AssistantThread
          draft="这个问题怎么拆"
          draftOk={true}
          loading={false}
          error={null}
          messages={[]}
          onDraftChange={() => {}}
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByLabelText('问Walker 助手');
    fireEvent.compositionStart(textarea);
    fireEvent.compositionEnd(textarea);

    now = 3300;
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();

    now = 3500;
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('用户向上滚动超过 40px 时暂停自动贴底', () => {
    const scrollToSpy = vi.fn();
    const baseProps = {
      draft: '',
      draftOk: false,
      loading: false,
      error: null,
      onDraftChange: () => {},
      onSubmit: () => {},
    };

    const { container, rerender } = render(
      <MemoryRouter>
        <AssistantThread
          {...baseProps}
          messages={[{ id: 'm1', role: 'assistant', text: '第一条', citations: [], aiUsedFlag: true }]}
        />
      </MemoryRouter>,
    );

    const log = container.querySelector('.assistant-log') as HTMLDivElement;
    let currentTop = 700;
    Object.defineProperty(log, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(log, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(log, 'scrollTop', {
      get: () => currentTop,
      set: (val: number) => {
        currentTop = val;
      },
      configurable: true,
    });
    log.scrollTo = scrollToSpy;
    scrollToSpy.mockClear();

    // 用户向上滚到距离底部 200px (> 40px)
    currentTop = 500;
    fireEvent.scroll(log);

    rerender(
      <MemoryRouter>
        <AssistantThread
          {...baseProps}
          messages={[
            { id: 'm1', role: 'assistant', text: '第一条', citations: [], aiUsedFlag: true },
            { id: 'm2', role: 'assistant', text: '第二条', citations: [], aiUsedFlag: true },
          ]}
        />
      </MemoryRouter>,
    );

    expect(currentTop).toBe(500);
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('citations 链接走逛路径 SSOT', () => {
    render(
      <MemoryRouter>
        <AssistantThread
          draft=""
          draftOk={false}
          loading={false}
          error={null}
          messages={[
            {
              role: 'assistant',
              text: 'duola 是站主。',
              citations: ['cc-intro'],
              aiUsedFlag: true,
            },
          ]}
          onDraftChange={() => {}}
          onSubmit={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /cc-intro|《/ })).toHaveAttribute(
      'href',
      `${dualEntry.browse.path}/cc-intro`,
    );
  });

  it('正确使用 SafeMarkdown 渲染富文本与代码', () => {
    const { container } = render(
      <MemoryRouter>
        <AssistantThread
          draft=""
          draftOk={false}
          loading={false}
          error={null}
          messages={[
            {
              role: 'assistant',
              text: '**加粗答案**\n```js\nconsole.log(1);\n```',
              citations: [],
              aiUsedFlag: true,
            },
          ]}
          onDraftChange={() => {}}
          onSubmit={() => {}}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector('strong')?.textContent).toBe('加粗答案');
    expect(container.querySelector('code')?.textContent).toContain('console.log(1)');
  });

  it('流式输出未完成时隐藏反馈按钮，完成后恢复展示', () => {
    const baseProps = {
      draft: '',
      draftOk: false,
      error: null,
      messages: [
        {
          id: 'message-stream-1',
          role: 'assistant' as const,
          text: '正在输出中',
          citations: [],
          aiUsedFlag: true,
        },
      ],
      onDraftChange: () => {},
      onSubmit: () => {},
      onFeedback: () => {},
    };
    const { rerender, queryByRole, getByRole } = render(
      <MemoryRouter>
        <AssistantThread {...baseProps} loading={true} streaming={true} />
      </MemoryRouter>,
    );
    expect(queryByRole('button', { name: '回答有帮助' })).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <AssistantThread {...baseProps} loading={false} streaming={false} />
      </MemoryRouter>,
    );
    expect(getByRole('button', { name: '回答有帮助' })).toBeInTheDocument();
  });
});
