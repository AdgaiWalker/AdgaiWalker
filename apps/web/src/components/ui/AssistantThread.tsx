/**
 * AssistantThread — 消息流 + 空态示例 + 输入条（纯展示，两壳共用：/ask 整页 / 搜索面板）。
 * 数据 in / 事件 out，无 API；单条消息渲染见 AssistantMessageItem。
 */
import { useEffect, useRef } from 'react';
import type { AssistantInteractionFeedback } from '@walker/shared';
import type { AssistantMessage } from '../../hooks/useAssistant';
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
  assistantName = '小影',
  inputRef: externalInputRef,
}: AssistantThreadProps) {
  const internalInputRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = externalInputRef ?? internalInputRef;
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // jsdom 等环境无 Element.scrollTo，可选调用兜底
    logRef.current?.scrollTo?.({ top: logRef.current.scrollHeight });
  }, [messages, loading]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(Math.max(el.scrollHeight, 44), 180);
    el.style.height = `${next}px`;
  }, [draft, inputRef]);

  const inputId = `${idPrefix}-input`;
  const inputDisabled = loading || disabled;

  return (
    <>
      <div className="assistant-log" ref={logRef}>
        {messages.length === 0 ? (
          <div className="assistant-empty">
            <p className="meta" style={{ marginBottom: 14 }}>
              关于 Dora、站内内容或学习路径，直接问；答不上会老实说不知道。
            </p>
            <div className="assistant-examples">
              {ASSISTANT_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  className="assistant-example-chip"
                  disabled={inputDisabled}
                  onClick={() => onAskExample?.(ex)}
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
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && loading && onStop) {
              e.preventDefault();
              onStop();
              return;
            }
            // Enter 发送、Shift+Enter 换行；输入法组词中不触发
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (draftOk && !inputDisabled) onSubmit();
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
            disabled={inputDisabled || !draftOk}
            onClick={onSubmit}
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
