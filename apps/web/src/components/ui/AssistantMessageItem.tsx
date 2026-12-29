/**
 * AssistantMessageItem — 单条对话消息渲染（用户原话 / 助手回答、引用、追问与反馈）。
 */
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AssistantInteractionFeedback } from '@walker/shared/assistant';
import type { JourneySurface } from '@walker/shared/ops';
import { getPostBySlug } from '../../content';
import type { AssistantMessage } from '../../hooks/useAssistant';
import { dualEntry } from '../../shared/dual-entry';
import { trackJourneyAct } from '../../shared/journey-probe';
import { SafeMarkdown } from './SafeMarkdown';

export const HIDDEN_HISTORY_ANSWER = '这条历史回答对应的成员已不在当前公开位置，内容已隐藏。';

export function AssistantMessageItem({
  message,
  isLatest,
  streaming,
  inputDisabled,
  surface = 'article',
  scopeSlug,
  onAskExample,
  onCitationClick,
  onFeedback,
}: {
  message: AssistantMessage;
  isLatest: boolean;
  streaming: boolean;
  inputDisabled: boolean;
  surface?: JourneySurface;
  scopeSlug?: string;
  onAskExample?: (text: string) => void;
  onCitationClick?: (messageId: string, targetSlug: string) => void;
  onFeedback?: (messageId: string, feedback: AssistantInteractionFeedback) => void;
}) {
  if (message.role === 'user') {
    return (
      <p className="assistant-msg assistant-msg-user">
        {message.text}
      </p>
    );
  }

  return (
    <div className="assistant-msg assistant-msg-bot">
      {message.hidden ? (
        <p className="meta">{HIDDEN_HISTORY_ANSWER}</p>
      ) : (
        <SafeMarkdown
          content={message.text}
          streaming={isLatest && streaming}
        />
      )}
      {!message.hidden && message.citations.length ? (
        <p className="success-meta">
          相关：
          {message.citations.map((slug) => {
            const post = getPostBySlug(slug);
            const target = `${dualEntry.browse.path}/${encodeURIComponent(slug)}`;
            return (
              <Link
                key={slug}
                to={target}
                onClick={() => {
                  trackJourneyAct('citation_click', { surface, target, slug });
                  if (message.id) onCitationClick?.(message.id, slug);
                }}
              >
                《{post?.title ?? slug}》
              </Link>
            );
          })}
        </p>
      ) : null}
      {!message.hidden ? (
        <p className="success-meta">
          {message.member ? `${message.member.name} · v${message.member.revision}` : message.aiUsedFlag ? 'AI' : '规则'}
          {message.partial ? ' · 未写完（到时间上限，先给你已生成的部分）' : ''}
          {message.delivery === 'partial' ? ' · 未完成' : ''}
          {message.stopped ? ' · 已停止' : ''}
        </p>
      ) : null}
      {!message.hidden && message.nextStep ? (
        <div className="assistant-next-step" style={{ marginTop: 8, padding: '8px 12px', borderLeft: '3px solid var(--accent, #6366f1)', background: 'var(--surface-sunken, rgba(0,0,0,0.03))', borderRadius: '0 4px 4px 0' }}>
          <p style={{ fontWeight: 600, fontSize: '0.9em', margin: '0 0 4px', color: 'var(--accent, #6366f1)' }}>
            {message.nextStep.bucketLabel ? `建议下一步（${message.nextStep.bucketLabel}）` : '建议下一步'}
          </p>
          <p style={{ margin: 0 }}>{message.nextStep.nextStep}</p>
          {message.nextStep.suggestedSlug ? (
            <p className="success-meta" style={{ marginTop: 4 }}>
              推荐参考：
              <Link
                to={`${dualEntry.browse.path}/${encodeURIComponent(message.nextStep.suggestedSlug)}`}
                onClick={() => {
                  const suggestedSlug = message.nextStep!.suggestedSlug!;
                  trackJourneyAct('citation_click', {
                    surface,
                    target: `${dualEntry.browse.path}/${encodeURIComponent(suggestedSlug)}`,
                    slug: suggestedSlug,
                  });
                }}
              >
                《{message.nextStep.suggestedTitle ?? message.nextStep.suggestedSlug}》
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
      {!message.hidden && message.quickReplies && message.quickReplies.length > 0 ? (
        <div className="assistant-examples" style={{ marginTop: 8 }}>
          {message.quickReplies.map((reply) => (
            <button
              key={reply}
              type="button"
              className="assistant-example-chip"
              disabled={inputDisabled}
              onClick={() => {
                trackJourneyAct('ask_starter_pick', {
                  surface,
                  label: reply,
                  ...(scopeSlug ? { slug: scopeSlug } : {}),
                });
                onAskExample?.(reply);
              }}
            >
              {reply}
            </button>
          ))}
        </div>
      ) : null}
      {!message.hidden && message.id && onFeedback && !(isLatest && streaming) ? (
        <div className="assistant-feedback-actions" aria-label="回答反馈">
          <button type="button" aria-label="回答有帮助" onClick={() => onFeedback(message.id!, 'helpful')}>
            <ThumbsUp size={14} aria-hidden="true" />
          </button>
          <button type="button" aria-label="回答没帮助" onClick={() => onFeedback(message.id!, 'not-helpful')}>
            <ThumbsDown size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
