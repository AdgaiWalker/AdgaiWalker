import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/http';
import {
  clearWebTelemetryForTest,
  getWebTelemetryEntries,
} from '../lib/web-telemetry';
import { dualEntry } from '../shared/dual-entry';
import { WEB_ROUTES } from '../shared/routes';
import { ToolsPage } from './ToolsPage';

vi.mock('../api/public-api', async () => {
  const actual =
    await vi.importActual<typeof import('../api/public-api')>('../api/public-api');
  return {
    ...actual,
    publicApi: {
      ...actual.publicApi,
      intake: vi.fn(),
      intakeStream: vi.fn(),
      intakeConfig: vi.fn().mockResolvedValue({
        guestQuota: 15,
        quotaMinLength: 4,
        rateLimit: 20,
        rateWindowMinutes: 10,
      }),
    },
  };
});

import { publicApi } from '../api/public-api';

const intake = vi.mocked(publicApi.intake);
const intakeStream = vi.mocked(publicApi.intakeStream);
const BODY = '想学 AI 写周报，每天只有半小时，不知道从哪开始';
const EXAMPLE = '想学 AI，从哪开始？';

const OK_RESULT = {
  clueId: 'clue-1',
  nextStep: '先选一个最小场景；连做三次记下卡点。',
  bucketId: 'learn-ai',
  aiUsedFlag: false,
  poolStatus: 'candidate',
  suggestedSlug: 'design-principles',
  suggestedTitle: '设计原则',
  quickReplies: ['提示词总写不符合预期', '想把 AI 接进已有流程'],
};

function stubMotion(reduce: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderChat() {
  return render(
    <MemoryRouter initialEntries={[WEB_ROUTES.ask]}>
      <ToolsPage />
    </MemoryRouter>,
  );
}

async function typeBody(user: ReturnType<typeof userEvent.setup>, text = BODY) {
  await user.type(screen.getByLabelText('描述你的卡点'), text);
}

describe('问（/tools）页面', () => {
  beforeEach(() => {
    intake.mockReset();
    intakeStream.mockReset();
    intakeStream.mockImplementation(({ body, source, history, sessionId, signal }) =>
      intake(body, { source: source ?? 'tools-visitor', history, sessionId, signal }),
    );
    window.sessionStorage.clear();
    clearWebTelemetryForTest();
    stubMotion(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('空态只留标题、书写卡与四条场景卡，移除所有拐杖文案', () => {
    renderChat();

    expect(
      screen.getByRole('heading', { name: dualEntry.ask.title }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('描述你的卡点')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: EXAMPLE })).toBeInTheDocument();

    expect(screen.queryByText(/说清卡点/)).toBeNull();
    expect(screen.queryByText(/试试：/)).toBeNull();
    expect(screen.queryByText(/游客可完整体验/)).toBeNull();
    expect(screen.queryByText(/这份结论是怎么来的/)).toBeNull();
  });

  it('示例只填入草稿并聚焦输入框，明确发送后才提交', async () => {
    intake.mockResolvedValue(OK_RESULT);
    const user = userEvent.setup();
    renderChat();

    const textarea = screen.getByLabelText('描述你的卡点');
    await user.click(screen.getByRole('button', { name: EXAMPLE }));
    expect(textarea).toHaveValue(EXAMPLE);
    expect(document.activeElement).toBe(textarea);
    expect(intake).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(intake).toHaveBeenCalledWith(
        EXAMPLE,
        expect.objectContaining({ source: 'tools-visitor' }),
      );
    });
    expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(1);
  });

  it('输入法组合确认 Enter 与刚结束组合 50ms 内不误发，常规 Enter 可发送', async () => {
    intake.mockResolvedValue(OK_RESULT);
    const user = userEvent.setup();
    renderChat();

    const textarea = screen.getByLabelText('描述你的卡点');
    await user.type(textarea, BODY);

    // keyCode 229（Safari/IME 组合确认键）
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    expect(intake).not.toHaveBeenCalled();

    // compositionend 与 confirming Enter 间隔 < 50ms
    fireEvent.compositionStart(textarea);
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13 });
    expect(intake).not.toHaveBeenCalled();

    // 常规键盘回车发送
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13 });
    await waitFor(() => {
      expect(intake).toHaveBeenCalledTimes(1);
    });
  });

  it('首页回邮卡带来的原话：进入后只自动发送一次', async () => {
    intake.mockResolvedValue(OK_RESULT);
    render(
      <MemoryRouter initialEntries={[{ pathname: WEB_ROUTES.ask, state: { ask: BODY } }]}>
        <ToolsPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(intake).toHaveBeenCalledWith(
        BODY,
        expect.objectContaining({ source: 'tools-visitor' }),
      );
    });
    expect(intake).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('先选一个最小场景')).toBeInTheDocument();
  });

  it('正常回答直出步骤、相关阅读与追问芯片，可静默复制', async () => {
    intake.mockResolvedValue(OK_RESULT);
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(document.querySelectorAll('.chat-answer')).toHaveLength(1);
    });
    expect(screen.getByText('先选一个最小场景')).toBeInTheDocument();
    expect(screen.getByText('连做三次记下卡点。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '设计原则' })).toHaveAttribute(
      'href',
      '/posts/design-principles',
    );
    expect(
      screen.getByRole('button', { name: '提示词总写不符合预期' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/继续追问：/)).toBeNull();
    expect(screen.queryByText(/AI 生成/)).toBeNull();
    expect(screen.queryByText(/这份结论是怎么来的/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(OK_RESULT.nextStep);
    });
    expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
  });

  it('生成中按停止可立即打断请求，撤回当轮并把原话还回输入框', async () => {
    let capturedSignal: AbortSignal | undefined;
    intake.mockImplementation(
      (_raw, options) =>
        new Promise((_resolve, reject) => {
          const signal =
            typeof options === 'object' && options !== null
              ? options.signal
              : undefined;
          capturedSignal = signal;
          signal?.addEventListener('abort', () => {
            reject(new DOMException('The user aborted a request.', 'AbortError'));
          });
        }),
    );

    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    const stopBtn = await screen.findByRole('button', { name: '停止' });
    expect(screen.getByText('正在拆解下一步…')).toBeInTheDocument();
    await user.click(stopBtn);

    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
      expect(screen.getByLabelText('描述你的卡点')).toHaveValue(BODY);
    });
    expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('网络异常时无声接管为本地规则拆解与相关文章，不出红色报错', async () => {
    intake.mockRejectedValue(new ApiError('network-error', 'offline'));
    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(document.querySelectorAll('.chat-answer')).toHaveLength(1);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/免费 AI 次数已用完/)).toBeNull();
    expect(screen.getByText(/先选一个最小场景/)).toBeInTheDocument();
    expect(
      getWebTelemetryEntries().some(
        (entry) =>
          entry.event === 'web.ai_graceful_degraded' &&
          entry.props?.code === 'network-error',
      ),
    ).toBe(true);
  });

  it('游客额度耗尽时仍交付本地规则拆解，并附一行克制提示', async () => {
    intake.mockRejectedValue(new ApiError('guest-quota-exceeded', 'quota'));
    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(document.querySelectorAll('.chat-answer')).toHaveLength(1);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/免费 AI 次数已用完/)).toBeInTheDocument();
    expect(screen.getByText(/先选一个最小场景/)).toBeInTheDocument();
  });

  it('连续两次提问各自成对，点击重新开始回到空态工作台', async () => {
    intake.mockResolvedValue(OK_RESULT);
    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(document.querySelectorAll('.chat-answer')).toHaveLength(1);
    });

    await typeBody(user, '第二个卡点：公众号选题总是定不下来');
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(2);
    });
    expect(document.querySelectorAll('.chat-answer')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: '重新开始' }));
    expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(0);
    expect(screen.getByRole('button', { name: EXAMPLE })).toBeInTheDocument();
  });

  it('流式生成期间实时渲染增量文本，完成后直接排版为步骤不重播打字机', async () => {
    let finish!: (res: typeof OK_RESULT) => void;
    intakeStream.mockImplementationOnce(
      ({ onDelta }) =>
        new Promise((resolve) => {
          onDelta('先选最小场景');
          finish = resolve;
        }),
    );

    const user = userEvent.setup();
    renderChat();
    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText('先选最小场景')).toBeInTheDocument();
    expect(document.querySelector('.answer-typing')).not.toBeNull();

    finish(OK_RESULT);
    await waitFor(() => {
      expect(screen.getByText('连做三次记下卡点。')).toBeInTheDocument();
    });
    expect(document.querySelector('.answer-steps')).not.toBeNull();
  });
});
