import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { dualEntry } from '../../shared/dual-entry';
import { AssistantThread } from './AssistantThread';

describe('AssistantThread 引用', () => {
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
