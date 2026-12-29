/**
 * AssistantThread — 消息流 + 空态示例 + 输入条（纯展示，两壳共用：/ask 整页 / 搜索面板）。
 * 数据 in / 事件 out，无 API；单条消息渲染见 AssistantMessageItem。
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { AssistantInteractionFeedback } from '@walker/shared/assistant';
import type { JourneySurface } from '@walker/shared/ops';
import type { AssistantMessage } from '../../hooks/useAssistant';
import { useAutoScrollPin, useImeEnterGuard } from '../../hooks/useUxGuard';
import { trackJourneyAct } from '../../shared/journey-probe';
import {
  AssistantMessageItem,
  HIDDEN_HISTORY_ANSWER,
} from './AssistantMessageItem';

export { HIDDEN_HISTORY_ANSWER };

export const ASSISTANT_EXAMPLES = [
  'Dora 是谁？',
  '想学 AI 从哪开始？',
  '这站能帮我什么？',
] as const;

export type AssistantThreadProps = {
  draft: string;
  draftOk: boolean;
  loading: boolean;
  disabled?: boolean;
  stopPending?: boolean;
  stopAvailable?: boolean;
  streaming?: boolean;
  error: string | null;
  messages: readonly AssistantMessage[];
  onDraftChange: (text: string) => void;
  onSubmit: () => void;
  onAskExample?: (text: string) => void;
  onCitationClick?: (messageId: string, targetSlug: string) => void;
  onFeedback?: (messageId: string, feedback: AssistantInteractionFeedback) => void;
  onStop?: () => void;
  /** 输入框 label/aria 前缀（整页与搜索面板区分） */
  idPrefix?: string;
  /** 行为探针面标识 */
  surface?: JourneySurface;
  /** 文章位置 slug（仅文章助手面） */
  scopeSlug?: string;
  /** 保留兼容 prop */
  compact?: boolean;
  /** 当前公开位置选中的成员名称。 */
  assistantName?: string;
  /** 外部焦点控制（如面板打开时聚焦）；不传则内部自建 */
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
};

export function AssistantThread({
  draft,
  draftOk,
  loading,
  disabled = false,
  stopPending = false,
  stopAvailable = true,
  streaming = false,
  error,
  messages,
  onDraftChange,
  onSubmit,
  onAskExample,
  onCitationClick,
  onFeedback,
  onStop,
  idPrefix = 'assistant',
  surface,
  scopeSlug,
  assistantName = 'Walker 助手',
  inputRef: externalInputRef,
}: AssistantThreadProps) {
  const resolvedSurface: JourneySurface = surface ?? (idPrefix.startsWith('omnibar') ? 'omnibar' : 'article');
  const internalInputRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = externalInputRef ?? internalInputRef;
  const logRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [hint, setHint] = useState<string | null>(null);
  const { compositionProps, isImeEnter } = useImeEnterGuard<HTMLTextAreaElement>();
  const { onScroll } = useAutoScrollPin(logRef, messages);

  useEffect(() => {
    if (draftOk && hint) setHint(null);
  }, [draftOk, hint]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(Math.max(el.scrollHeight, 44), 180);
    el.style.height = `${next}px`;
  }, [draft, inputRef]);

  const inputId = `${idPrefix}-input`;
  const inputDisabled = loading || disabled;

  const trySubmit = () => {
    if (inputDisabled) return;
    if (!draftOk) {
      setHint('请先写下你的问题（至少 2 个字）');
      inputRef.current?.focus();
      return;
    }
    setHint(null);
    onSubmit();
  };

  return (
    <>
      <div className="assistant-log" ref={logRef} onScroll={onScroll}>
        {messages.length === 0 ? (
          <div className="assistant-empty">
            <div className="assistant-examples">
              {ASSISTANT_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  className="assistant-example-chip"
                  disabled={inputDisabled}
                  onClick={() => {
                    trackJourneyAct('ask_starter_pick', {
                      surface: resolvedSurface,
                      label: ex,
                      ...(scopeSlug ? { slug: scopeSlug } : {}),
                    });
                    onAskExample?.(ex);
                  }}
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="assistant-thread">
            {messages.map((m, i) => (
              <AssistantMessageItem
                key={m.id ?? `${m.role}-${i}`}
                message={m}
                isLatest={i === messages.length - 1}
                streaming={streaming}
                inputDisabled={inputDisabled}
                surface={resolvedSurface}
                scopeSlug={scopeSlug}
                onAskExample={onAskExample}
                onCitationClick={onCitationClick}
                onFeedback={onFeedback}
              />
            ))}
            {loading ? (
              streaming ? (
                <p className="meta assistant-streaming" aria-live="polite">
                  {assistantName}正在说…
                  {onStop ? (
                    <button
                      type="button"
                      className="assistant-stop"
                      onClick={onStop}
                      disabled={stopPending || !stopAvailable}
                    >
                      {stopPending ? '正在停止…' : '停止'}
                    </button>
                  ) : null}
                </p>
              ) : (
                <p className="meta" aria-live="polite">
                  {assistantName}正在想…（答到一半也会先把已经写好的给你）
                </p>
              )
            ) : null}
          </div>
        )}
      </div>

      <div className="assistant-composer">
        <label htmlFor={inputId} className="sr-only">
          {`问${assistantName}`}
        </label>
        <textarea
          id={inputId}
          ref={inputRef}
          value={draft}
          aria-invalid={hint ? 'true' : undefined}
          aria-describedby={hint ? hintId : undefined}
          {...compositionProps}
          onFocus={() =>
            trackJourneyAct('ask_focus', {
              surface: resolvedSurface,
              ...(scopeSlug ? { slug: scopeSlug } : {}),
            })
          }
          onChange={(e) => {
            if (hint) setHint(null);
            onDraftChange(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && loading && onStop) {
              e.preventDefault();
              onStop();
              return;
            }
            // Enter 发送、Shift+Enter 换行；输入法组词中及防误发窗口内不触发
            if (e.key === 'Enter' && !e.shiftKey && !isImeEnter(e)) {
              e.preventDefault();
              trySubmit();
            }
          }}
          placeholder={
            loading
              ? `${assistantName}正在回答…`
              : '问点什么…'
          }
          disabled={inputDisabled}
          rows={2}
        />
        {hint ? (
          <p id={hintId} className="field-hint" role="alert">
            {hint}
          </p>
        ) : null}
        {loading && onStop ? (
          <button
            type="button"
            className="btn-ghost assistant-stop chat-stop-btn"
            onClick={onStop}
            disabled={stopPending || !stopAvailable}
            title="停止生成（按 Esc 键亦可）"
          >
            {stopPending ? '停止中…' : '停止回答'}
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary assistant-send"
            disabled={inputDisabled}
            onClick={trySubmit}
          >
            发送
          </button>
        )}
      </div>

      {error ? (
        <div className="alert-fail" role="alert">
          {error}
        </div>
      ) : null}
    </>
  );
}
