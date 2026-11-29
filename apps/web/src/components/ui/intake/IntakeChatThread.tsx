/**
 * IntakeChatThread — 问（/tools）对话流：纸页直出回答、站内延伸、追问建议与静默复制回执。
 * 无来源调试标签与折叠依据墙，让内容和动作自己说话。
 */
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { useMemo } from 'react';
import type {
  IntakeChatTurn,
  IntakeRelatedPost,
} from '../../../hooks/useIntakeChat';
import { useCopyFeedback } from '../../../hooks/useCopyFeedback';
import { useTypewriter } from '../../../hooks/useTypewriter';
import { dualEntry } from '../../../shared/dual-entry';
import { WEB_ROUTES } from '../../../shared/routes';
import { postHref } from '../../paper/EntryList';
import { TransitionLink } from '../../paper/TransitionLink';
import { IntakeNextStepBody } from './IntakeNextStepBody';

export type IntakeChatThreadProps = {
  turns: readonly IntakeChatTurn[];
  onSendQuickReply?: (text: string) => void;
  loading?: boolean;
};

const COPY_RESET_MS = 2200;
const ASK_BROWSE_RETURN = {
  href: WEB_ROUTES.ask,
  label: dualEntry.ask.label,
} as const;

function AskReplyItem({
  turn,
  isLatest,
  loading,
  onSendQuickReply,
}: {
  turn: IntakeChatTurn;
  isLatest: boolean;
  loading: boolean;
  onSendQuickReply?: (text: string) => void;
}) {
  const answer = turn.answer!;
  const animate = isLatest && !turn.restored && !turn.streamed;
  const { visible, done } = useTypewriter(answer.nextStep, { enabled: animate });
  const { isCopied, copy } = useCopyFeedback(COPY_RESET_MS);
  const copied = isCopied();

  const typing = animate && !done;

  const relatedLinks = useMemo(() => {
    const items: IntakeRelatedPost[] = [];
    const seen = new Set<string>();
    if (answer.suggestedSlug) {
      const url = postHref(answer.suggestedSlug);
      seen.add(url);
      items.push({
        title: answer.suggestedTitle || answer.suggestedSlug,
        url,
      });
    }
    for (const post of turn.relatedPosts ?? []) {
      if (seen.has(post.url)) continue;
      seen.add(post.url);
      items.push(post);
      if (items.length >= 3) break;
    }
    return items.slice(0, 3);
  }, [answer.suggestedSlug, answer.suggestedTitle, turn.relatedPosts]);

  const showFollowups =
    isLatest && !typing && Boolean(answer.quickReplies?.length);

  return (
    <div className="ask-reply chat-answer">
      <IntakeNextStepBody
        nextStep={answer.nextStep}
        typing={typing}
        visible={visible}
      />

      {!typing && relatedLinks.length > 0 ? (
        <ul className="ask-related" aria-label="站内相关阅读">
          {relatedLinks.map((item) => (
            <li key={item.url}>
              <TransitionLink
                to={item.url}
                fromBrowse={ASK_BROWSE_RETURN}
                titleSelector=".ask-related-title"
                className="ask-related-link"
              >
                <ArrowUpRight size={14} aria-hidden />
                <span className="ask-related-title">{item.title}</span>
              </TransitionLink>
            </li>
          ))}
        </ul>
      ) : null}

      {showFollowups ? (
        <div className="ask-followups" role="group" aria-label="追问建议">
          {answer.quickReplies!.map((reply, idx) => (
            <button
              key={idx}
              type="button"
              className="ask-followup-chip"
              disabled={loading}
              onClick={() => onSendQuickReply?.(reply)}
            >
              {reply}
            </button>
          ))}
        </div>
      ) : null}

      {!typing ? (
        <div className="ask-reply-foot">
          <button
            type="button"
            className="quiet-btn ask-copy-btn"
            onClick={() => void copy(answer.nextStep)}
          >
            {copied ? (
              <Check size={13} aria-hidden />
            ) : (
              <Copy size={13} aria-hidden />
            )}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
          {turn.degradedNotice ? (
            <span className="meta ask-degraded-note">{turn.degradedNotice}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function IntakeChatThread({
  turns,
  onSendQuickReply,
  loading = false,
}: IntakeChatThreadProps) {
  return (
    <div className="ask-thread assistant-thread">
      {turns.map((turn, index) => {
        const isLast = index === turns.length - 1;
        return (
          <article key={turn.id} className="ask-turn">
            <p className="assistant-msg assistant-msg-user ask-question">
              {turn.body}
            </p>

            {turn.answer ? (
              <AskReplyItem
                turn={turn}
                isLatest={isLast}
                loading={loading}
                onSendQuickReply={onSendQuickReply}
              />
            ) : turn.error ? (
              <p className="alert-fail" role="alert">
                {turn.error}
              </p>
            ) : turn.streamingText ? (
              <div className="ask-reply chat-answer">
                <p className="answer-typing" aria-live="polite">
                  {turn.streamingText}
                  <span className="answer-caret" aria-hidden />
                </p>
              </div>
            ) : (
              <p className="ask-pending" aria-live="polite">
                <span className="ask-pending-dot" aria-hidden />
                <span>正在拆解下一步…</span>
              </p>
            )}
          </article>
        );
      })}
    </div>
  );
}
