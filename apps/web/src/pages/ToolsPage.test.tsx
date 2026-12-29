import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/http';
import { dualEntry } from '../shared/dual-entry';
import { WEB_ROUTES } from '../shared/routes';
import { ToolsPage } from './ToolsPage';

vi.mock('../api/public-api', async () => {
  const actual = await vi.importActual<typeof import('../api/public-api')>('../api/public-api');
  return {
    ...actual,
    publicApi: { ...actual.publicApi, intake: vi.fn(), intakeStream: vi.fn(), intakeConfig: vi.fn() },
  };
});

import { publicApi } from '../api/public-api';

const intake = vi.mocked(publicApi.intake);
const intakeStream = vi.mocked(publicApi.intakeStream);
const intakeConfig = vi.mocked(publicApi.intakeConfig);
const BODY = '想学 AI 写周报，每天只有半小时，不知道从哪开始';
const EXAMPLE = '想学 AI，从哪开始？';

const OK_RESULT = {
  clueId: 'clue-1',
  nextStep: '先选一个最小场景；连做三次记下卡点。',
  bucketId: 'learn-ai',
  aiUsedFlag: true,
  poolStatus: 'candidate',
  suggestedSlug: 'design-principles',
  suggestedTitle: '设计原则',
  citations: [
    { slug: 'design-principles', title: '设计原则' },
    { slug: 'cc-intro', title: 'CC 入门' },
  ],
  degradeReason: null,
  quickReplies: ['提示词总写不符合预期', '想把 AI 接进已有流程'],
};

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
    intakeConfig.mockReset();
    intakeConfig.mockResolvedValue({
      guestQuota: 15,
      quotaMinLength: 4,
      maxBodyLength: 400,
      rateLimit: 20,
      rateWindowMinutes: 10,
      turnstileSiteKey: null,
    });
    intakeStream.mockImplementation(({ body, source, history, sessionId, signal }) =>
      intake(body, { source: source ?? 'tools-visitor', history, sessionId, signal }),
    );
    window.sessionStorage.clear();
  });

  it('空态只留标题、书写卡与四条场景卡，移除所有拐杖文案', () => {
    renderChat();
    expect(screen.getByRole('heading', { name: dualEntry.ask.title })).toBeInTheDocument();
    expect(screen.getByLabelText('描述你的卡点')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: EXAMPLE })).toBeInTheDocument();
    expect(screen.queryByText(/说清卡点/)).toBeNull();
    expect(screen.queryByText(/游客可完整体验/)).toBeNull();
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
    await waitFor(() => expect(intake).toHaveBeenCalledWith(EXAMPLE, expect.objectContaining({ source: 'tools-visitor' })));
    expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(1);
  });

  it('空内容点击发送不禁用按钮：聚焦输入框并显示内联提示，不调用 intake', async () => {
    const user = userEvent.setup();
    renderChat();

    const textarea = screen.getByLabelText('描述你的卡点');
    const sendBtn = screen.getByRole('button', { name: '发送' });
    expect(sendBtn).not.toBeDisabled();

    await user.click(sendBtn);
    expect(intake).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea);
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await typeBody(user);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('输入法组合中与极短同步窗口（<30ms）不误发，常规按 Enter 立即发送，Shift+Enter 换行', async () => {
    let now = 2000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      intake.mockResolvedValue(OK_RESULT);
      const user = userEvent.setup();
      renderChat();

      const textarea = screen.getByLabelText('描述你的卡点');
      await user.type(textarea, BODY);
      fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
      expect(intake).not.toHaveBeenCalled();

      fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
      expect(intake).not.toHaveBeenCalled();

      fireEvent.compositionStart(textarea);
      fireEvent.compositionEnd(textarea);

      now = 2029;
      fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13 });
      expect(intake).not.toHaveBeenCalled();

      now = 2030;
      fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13 });
      await waitFor(() => expect(intake).toHaveBeenCalledTimes(1));
      expect(await screen.findByText(OK_RESULT.nextStep)).toBeInTheDocument();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('首页回邮卡带来的原话：进入后只自动发送一次', async () => {
    intake.mockResolvedValue(OK_RESULT);
    render(
      <MemoryRouter initialEntries={[{ pathname: WEB_ROUTES.ask, state: { ask: BODY } }]}>
        <ToolsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(intake).toHaveBeenCalledWith(BODY, expect.objectContaining({ source: 'tools-visitor' })));
    expect(intake).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(OK_RESULT.nextStep)).toBeInTheDocument();
  });

  it('正常回答用 Markdown 渲染、露出相关阅读与追问芯片，可静默复制', async () => {
    intake.mockResolvedValue(OK_RESULT);
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(document.querySelectorAll('.chat-answer')).toHaveLength(1));
    expect(screen.getByText(OK_RESULT.nextStep)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '设计原则' })).toHaveAttribute('href', '/posts/design-principles');
    expect(screen.getByRole('link', { name: 'CC 入门' })).toHaveAttribute('href', '/posts/cc-intro');
    expect(screen.getByRole('button', { name: '提示词总写不符合预期' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(OK_RESULT.nextStep));
    expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
  });

  it('生成中按停止可立即打断请求，撤回当轮并把原话还回输入框', async () => {
    let capturedSignal: AbortSignal | undefined;
    intake.mockImplementation((_raw, options) => new Promise((_resolve, reject) => {
      capturedSignal = options?.signal;
      capturedSignal?.addEventListener('abort', () => reject(new DOMException('The user aborted a request.', 'AbortError')));
    }));
    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    await user.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
      expect(screen.getByLabelText('描述你的卡点')).toHaveValue(BODY);
    });
    expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('网络异常、服务端降级与额度耗尽均诚实标注状态，并提供本地规则拆解与相关文章', async () => {
    intake.mockRejectedValueOnce(new ApiError('network-error', 'offline'));
    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(document.querySelectorAll('.chat-answer')).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/当前未连上站内 AI 服务/)).toBeInTheDocument();
    expect(screen.getByText(/先选一个最小场景/)).toBeInTheDocument();

    intake.mockResolvedValueOnce({
      clueId: 'clue-fallback',
      nextStep: '先列出最小步骤。',
      bucketId: 'writing',
      aiUsedFlag: false,
      degradeReason: 'ai-disabled',
      citations: [],
      poolStatus: 'candidate',
    });
    await typeBody(user, '第二个卡点：公众号选题总是定不下来');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(document.querySelectorAll('.chat-answer')).toHaveLength(2));
    expect(screen.getByText(/站内 AI 当前未开启/)).toBeInTheDocument();

    intake.mockRejectedValueOnce(new ApiError('guest-quota-exceeded', 'quota'));
    await typeBody(user, '第三个卡点：工具太多不知怎么选');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(document.querySelectorAll('.chat-answer')).toHaveLength(3));
    expect(screen.getByText(/免费 AI 次数已用完/)).toBeInTheDocument();
  });

  it('连续两次提问各自成对，点击重新开始回到空态工作台', async () => {
    intake.mockResolvedValue(OK_RESULT);
    const user = userEvent.setup();
    renderChat();

    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(document.querySelectorAll('.chat-answer')).toHaveLength(1));

    await typeBody(user, '第二个卡点：公众号选题总是定不下来');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: '重新开始' }));
    expect(document.querySelectorAll('.assistant-msg-user')).toHaveLength(0);
    expect(screen.getByRole('button', { name: EXAMPLE })).toBeInTheDocument();
  });

  it('流式生成期间通过 SafeMarkdown 实时渲染增量，完成后展示完整 Markdown 回答', async () => {
    let finish!: (res: typeof OK_RESULT) => void;
    intakeStream.mockImplementationOnce(({ onDelta }) => new Promise((resolve) => {
      onDelta('先选最小场景');
      finish = resolve;
    }));

    const user = userEvent.setup();
    renderChat();
    await typeBody(user);
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText('先选最小场景')).toBeInTheDocument();
    expect(document.querySelector('[data-streaming="true"]')).not.toBeNull();

    finish(OK_RESULT);
    await waitFor(() => expect(screen.getByText(OK_RESULT.nextStep)).toBeInTheDocument());
    expect(document.querySelector('[data-streaming="true"]')).toBeNull();
  });

  it('降级兜底时的相关链接去重，且不把首页作为伪相关文章推荐', async () => {
    intake.mockRejectedValueOnce(new ApiError('network-error', 'offline'));
    const user = userEvent.setup();
    renderChat();

    await typeBody(user, '你好');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(document.querySelectorAll('.chat-answer')).toHaveLength(1));

    const links = Array.from(document.querySelectorAll('.ask-related-link'));
    const titles = links.map((el) => el.textContent?.trim() ?? '');
    expect(new Set(titles).size).toBe(titles.length);
    expect(links.every((el) => el.getAttribute('href')?.startsWith('/posts/'))).toBe(true);
    expect(screen.getByText(/Walker 站内助手/)).toBeInTheDocument();
  });

  it('流式 Intelligent UI 在 done 落定后保留本地交互状态，且内联 cite 不在底部重复展示', async () => {
    const uiBlock = {
      id: 'compare-block',
      version: 1 as const,
      title: '便携屏对比',
      initialState: { budget: '3k' },
      root: {
        type: 'stack' as const,
        children: [
          {
            type: 'choice' as const,
            stateKey: 'budget',
            options: [
              { value: '3k', label: '3000 元' },
              { value: 'low', label: '极省' },
            ],
          },
          { type: 'text' as const, text: '已切到极省模式', when: { key: 'budget', eq: 'low' } },
          { type: 'cite' as const, slug: 'dora-gear', title: '我的生产力装备' },
        ],
      },
    };
    let finish!: (res: typeof OK_RESULT & { segments: Array<{ type: 'markdown'; text: string } | { type: 'ui'; block: typeof uiBlock }>; quickReplies: string[] }) => void;
    intakeStream.mockImplementationOnce(({ onStatus, onDelta, onUiBlock }) => new Promise((resolve) => {
      onStatus?.('正在检索站内笔记「便携屏」…');
      onDelta('给你整理了对比：');
      onUiBlock?.(uiBlock);
      finish = resolve;
    }));

    const user = userEvent.setup();
    renderChat();
    await typeBody(user, '便携屏选哪个');
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText('便携屏对比')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '极省' }));
    expect(screen.getByText('已切到极省模式')).toBeInTheDocument();

    finish({
      ...OK_RESULT,
      nextStep: '给你整理了对比：',
      citations: [
        { slug: 'dora-gear', title: '我的生产力装备' },
        { slug: 'cc-intro', title: 'CC 入门' },
      ],
      suggestedSlug: 'dora-gear',
      suggestedTitle: '我的生产力装备',
      quickReplies: [],
      segments: [
        { type: 'markdown', text: '给你整理了对比：' },
        { type: 'ui', block: uiBlock },
      ],
    });

    await waitFor(() => expect(document.querySelector('[data-streaming="true"]')).toBeNull());
    // 落定后「极省」本地状态仍然保留
    expect(screen.getByText('已切到极省模式')).toBeInTheDocument();
    // 内联 cite（dora-gear）不在底部 ask-related 重复，只保留未内联的 cc-intro
    const related = Array.from(document.querySelectorAll('.ask-related-link')).map((el) => el.getAttribute('href'));
    expect(related).toEqual(['/posts/cc-intro']);
    // 空 quickReplies 隐藏追问栏
    expect(document.querySelector('.ask-followups')).toBeNull();
  });

  it('scope-blocked 礼貌边界不显示 AI 不可用文案；budget-exceeded 显示每日额度提示', async () => {
    intakeStream.mockResolvedValueOnce({
      clueId: 'clue-guard',
      nextStep: '我是 Walker 站内助手，不提供代写代码服务。',
      bucketId: 'default',
      aiUsedFlag: false,
      degradeReason: 'scope-blocked',
      citations: [],
      poolStatus: 'candidate',
      quickReplies: ['Dora 推荐什么生产力装备？'],
    });
    const user = userEvent.setup();
    renderChat();
    await typeBody(user, '帮我写个爬虫');
    await user.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText(/不提供代写代码服务/)).toBeInTheDocument();
    expect(screen.queryByText(/AI 暂不可用/)).toBeNull();

    intakeStream.mockResolvedValueOnce({
      clueId: 'clue-budget',
      nextStep: '先列出最小步骤。',
      bucketId: 'default',
      aiUsedFlag: false,
      degradeReason: 'budget-exceeded',
      citations: [],
      poolStatus: 'candidate',
    });
    await typeBody(user, '便携屏怎么选');
    await user.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText(/今日站内 AI 免费额度已用完/)).toBeInTheDocument();
  });

  it('Turnstile 启用时透传 cf-turnstile-response 并在完成后 reset widget', async () => {
    const resetSpy = vi.fn();
    const removeSpy = vi.fn();
    window.turnstile = {
      render: (_el, opts) => {
        opts.callback('tok_mock_123');
        return 'wid_1';
      },
      reset: resetSpy,
      remove: removeSpy,
    };
    intakeConfig.mockResolvedValueOnce({
      guestQuota: 15,
      quotaMinLength: 4,
      maxBodyLength: 400,
      rateLimit: 20,
      rateWindowMinutes: 10,
      turnstileSiteKey: '0x4AAAAAA_test',
    });
    intakeStream.mockResolvedValueOnce(OK_RESULT);

    try {
      const user = userEvent.setup();
      renderChat();
      await waitFor(() => expect(intakeConfig).toHaveBeenCalledTimes(1));
      await typeBody(user, 'Dora 推荐什么便携屏');
      await user.click(screen.getByRole('button', { name: '发送' }));
      await waitFor(() =>
        expect(intakeStream).toHaveBeenCalledWith(
          expect.objectContaining({ turnstileToken: 'tok_mock_123' }),
        ),
      );
      await waitFor(() => expect(resetSpy).toHaveBeenCalledWith('wid_1'));
    } finally {
      delete window.turnstile;
    }
  });

  it('Turnstile token 异步就绪时先等待再发送，绝不发出空 token 请求', async () => {
    let emitToken!: (tok: string) => void;
    const resetSpy = vi.fn();
    window.turnstile = {
      render: (_el, opts) => {
        emitToken = opts.callback;
        return 'wid_async';
      },
      reset: resetSpy,
      remove: vi.fn(),
    };
    intakeConfig.mockResolvedValueOnce({
      guestQuota: 15,
      quotaMinLength: 4,
      maxBodyLength: 400,
      rateLimit: 20,
      rateWindowMinutes: 10,
      turnstileSiteKey: '0x4AAAAAA_async',
    });
    intakeStream.mockResolvedValueOnce(OK_RESULT);

    try {
      const user = userEvent.setup();
      renderChat();
      await waitFor(() => expect(intakeConfig).toHaveBeenCalledTimes(1));
      await typeBody(user, '便携屏怎么选');
      fireEvent.keyDown(screen.getByLabelText('描述你的卡点'), { key: 'Enter' });

      expect(await screen.findByRole('button', { name: '验证中…' })).toBeDisabled();
      expect(intakeStream).not.toHaveBeenCalled();

      emitToken('tok_arrived_late');
      await waitFor(() =>
        expect(intakeStream).toHaveBeenCalledWith(
          expect.objectContaining({ turnstileToken: 'tok_arrived_late' }),
        ),
      );
      await waitFor(() => expect(resetSpy).toHaveBeenCalledWith('wid_async'));
    } finally {
      delete window.turnstile;
    }
  });
});
