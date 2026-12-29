/**
 * 问（/tools）— 暖纸提问台：空态只有标题、自适书写卡与四条可点场景卡；
 * 对话展开后按需显现停止、追问与重新开始，异常无声接管。
 */
import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { AskNavigationState } from '../components/paper/AskPostcard';
import { IntakeChatThread } from '../components/ui/intake/IntakeChatThread';
import { IntakeComposer } from '../components/ui/intake/IntakeComposer';
import { TurnstileWidget } from '../components/ui/intake/TurnstileWidget';
import { useIntakeChat } from '../hooks/useIntakeChat';
import { useI18n } from '../i18n/context';
import { trackJourneyAct } from '../shared/journey-probe';

export function ToolsPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { locale, t } = useI18n();
  const chat = useIntakeChat(locale);
  const { turns, loading, onDraftChange, send, stop, reset } = chat;
  const consumedAskRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const focusRafRef = useRef<number | null>(null);

  const scheduleFocus = useCallback((fn: (el: HTMLTextAreaElement) => void = (el) => el.focus()) => {
    if (focusRafRef.current !== null) window.cancelAnimationFrame(focusRafRef.current);
    focusRafRef.current = window.requestAnimationFrame(() => {
      focusRafRef.current = null;
      const el = inputRef.current;
      if (el) fn(el);
    });
  }, []);

  useEffect(() => () => {
    if (focusRafRef.current !== null) {
      window.cancelAnimationFrame(focusRafRef.current);
      focusRafRef.current = null;
    }
  }, []);

  const q = params.get('q');
  useEffect(() => {
    if (q) onDraftChange(q);
  }, [q, onDraftChange]);

  // 回邮卡寄来的原话：只发一次，随即清掉 history state，刷新不会重发
  // 用 0ms 宏任务避开 StrictMode 初次模拟卸载触发 stop() 自中断
  const carried = (location.state as AskNavigationState | null)?.ask?.trim();
  useEffect(() => {
    if (!carried || consumedAskRef.current) return;
    const timer = window.setTimeout(() => {
      consumedAskRef.current = true;
      navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, state: null },
      );
      onDraftChange(carried);
      void send(carried);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [carried, location.pathname, location.search, navigate, onDraftChange, send]);

  // 生成期间任意位置按 Esc 均可立即收回当轮并还原原话
  useEffect(() => {
    if (!loading) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        stop();
        scheduleFocus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loading, stop, scheduleFocus]);

  const handleSend = useCallback(() => {
    void send();
  }, [send]);

  const handleStop = useCallback(() => {
    stop();
    scheduleFocus();
  }, [stop, scheduleFocus]);

  const handleQuickReply = useCallback(
    (replyText: string) => {
      void send(replyText);
    },
    [send],
  );

  const handlePickExample = useCallback(
    (example: string) => {
      trackJourneyAct('ask_starter_pick', { surface: 'tools', label: example });
      onDraftChange(example);
      inputRef.current?.focus();
      scheduleFocus((el) => {
        el.focus();
        el.setSelectionRange(example.length, example.length);
      });
    },
    [onDraftChange, scheduleFocus],
  );

  const handleReset = useCallback(() => {
    trackJourneyAct('ask_reset', { surface: 'tools' });
    reset();
    scheduleFocus();
  }, [reset, scheduleFocus]);

  const hasTurns = turns.length > 0;
  const onRetryVerify = (chat.turnstileSiteKey || chat.turnstileForceVisible) && chat.verifyNotice
    ? chat.retryTurnstile
    : undefined;

  return (
    <div className={`measure ask-page ${hasTurns ? 'is-active' : 'is-empty'}`}>
      <header className="ask-head">
        <div className="page-head-row">
          <h1 className="page-title">{t.ask.title}</h1>
          {hasTurns ? (
            <button
              type="button"
              className="quiet-btn ask-reset-btn"
              onClick={handleReset}
            >
              <RotateCcw size={13} aria-hidden />
              <span>{t.ask.restart}</span>
            </button>
          ) : null}
        </div>
      </header>

      {!hasTurns ? (
        <>
          <IntakeComposer
            inputRef={inputRef}
            draft={chat.draft}
            draftOk={chat.draftOk}
            loading={loading}
            verifying={chat.verifying}
            externalNotice={chat.verifyNotice}
            onRetryVerify={onRetryVerify}
            onDraftChange={onDraftChange}
            onSend={handleSend}
            onStop={handleStop}
          />
          <div className="ask-starters" role="group" aria-label={t.ask.startersAria}>
            {t.ask.examples.map((example) => (
              <button
                key={example}
                type="button"
                className="ask-starter-chip"
                disabled={loading}
                onClick={() => handlePickExample(example)}
              >
                {example}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="ask-stream">
            <IntakeChatThread
              turns={turns}
              onSendQuickReply={handleQuickReply}
              loading={loading}
            />
          </div>
          <div className="ask-dock">
            <IntakeComposer
              inputRef={inputRef}
              hasTurns
              draft={chat.draft}
              draftOk={chat.draftOk}
              loading={loading}
              verifying={chat.verifying}
              externalNotice={chat.verifyNotice}
              onRetryVerify={onRetryVerify}
              onDraftChange={onDraftChange}
              onSend={handleSend}
              onStop={handleStop}
            />
          </div>
        </>
      )}
      {chat.turnstileSiteKey ? (
        <div className="ask-turnstile-host">
          <TurnstileWidget
            siteKey={chat.turnstileSiteKey}
            action="intake"
            resetNonce={chat.turnstileResetNonce}
            forceVisible={chat.turnstileForceVisible}
            onToken={chat.onTurnstileToken}
            onStatusChange={chat.onTurnstileStatusChange}
          />
        </div>
      ) : null}
    </div>
  );
}
