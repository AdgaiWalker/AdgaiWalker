import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskPostcard } from './AskPostcard';

function AskProbe() {
  const location = useLocation();
  return <div data-testid="ask-probe">{JSON.stringify(location.state)}</div>;
}

function renderPostcard(onSend?: (text: string) => void) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route index element={<AskPostcard onSend={onSend} />} />
        <Route path="tools" element={<AskProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('AskPostcard 回邮卡', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('极简自明，静息主按钮保持可点；空提交聚焦输入框并显示内联提示，寄出后带着原话进入问页', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    renderPostcard(spy);
    for (const crutch of ['回邮卡', '免登录', '试试：']) {
      expect(screen.queryByText(crutch)).not.toBeInTheDocument();
    }
    const send = screen.getByRole('button', { name: '寄出' });
    const input = screen.getByLabelText('写下你卡在哪');
    expect(send).not.toBeDisabled();

    await user.click(send);
    expect(spy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await user.type(input, '想学 AI 写周报，不知道从哪开始');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(send);
    expect(spy).toHaveBeenCalledWith('想学 AI 写周报，不知道从哪开始');
  });

  it('Enter 直接寄出，Shift+Enter 仅换行不提交', async () => {
    const user = userEvent.setup();
    renderPostcard();
    const input = screen.getByLabelText('写下你卡在哪');
    await user.type(input, '想学 AI{Shift>}{Enter}{/Shift}从哪开始');
    expect(screen.queryByTestId('ask-probe')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('ask-probe')).toHaveTextContent('想学 AI\\n从哪开始');
  });

  it('输入法组合结束 500ms 内拦截误按 Enter，超过 500ms 后正常寄出', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const spy = vi.fn();
    renderPostcard(spy);
    const input = screen.getByLabelText('写下你卡在哪');
    fireEvent.change(input, { target: { value: '中文输入问题' } });

    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);

    now = 1200;
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    expect(spy).not.toHaveBeenCalled();

    now = 1499;
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    expect(spy).not.toHaveBeenCalled();

    now = 1500;
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('中文输入问题');
  });

  it('传入 onSend 时仅回调不跳转 /tools', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    renderPostcard(spy);
    await user.type(screen.getByLabelText('写下你卡在哪'), '这篇第二步怎么做');
    await user.click(screen.getByRole('button', { name: '寄出' }));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('这篇第二步怎么做');
    expect(screen.queryByTestId('ask-probe')).toBeNull();
  });
});
