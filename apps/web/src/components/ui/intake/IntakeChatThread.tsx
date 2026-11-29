/**
 * IntakeChatThread — 问（/tools）对话流：纸页直出回答、站内延伸、追问建议与静默复制回执。
 * 无来源调试标签与折叠依据墙，让内容和动作自己说话。
 */
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type {
  IntakeChatTurn,
  IntakeRelatedPost,
} from '../../../hooks/useIntakeChat';
import { useTypewriter } from '../../../hooks/useTypewriter';
import { outlineNextStep, splitInlineMarkup } from '../../../lib/next-step-outline';
import { handleTransitionLinkClick } from '../../../lib/view-transition';
import type { BrowseLocationState } from '../../../shared/browse-return';
import { dualEntry } from '../../../shared/dual-entry';
import { WEB_ROUTES } from '../../../shared/routes';
import { postHref } from '../../paper/EntryList';

export type IntakeChatThreadProps = {
  turns: readonly IntakeChatTurn[];
  onSendQuickReply?: (text: string) => void;
  loading?: boolean;
};

const COPY_RESET_MS = 2200;

function InlineText({ text }: { text: string }) {
  return (
    <>
      {splitInlineMarkup(text).map((piece, index) => {
        if (piece.kind === 'code') return <code key={index}>{piece.text}</code>;
        if (piece.kind === 'strong') return <strong key={index}>{piece.text}</strong>;
        return <span key={index}>{piece.text}</span>;
      })}
    </>
  );
}

function makeAskBrowseState(): BrowseLocationState {
  return {
    fromBrowse: {
      href: WEB_ROUTES.ask,
      label: dualEntry.ask.label,
      scrollY: typeof window !== 'undefined' ? window.scrollY : 0,
    },
  };
}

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
  const navigate = useNavigate();
  const animate = isLatest && !turn.restored && !turn.streamed;
  const { visible, done } = useTypewriter(answer.nextStep, { enabled: animate });
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(answer.nextStep);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(
        () => setCopied(false),
        COPY_RESET_MS,
      );
    } catch {
      /* 剪贴板不可用时静默 */
    }
  }, [answer.nextStep]);

  const steps = outlineNextStep(answer.nextStep);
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
      {typing ? (
        <p className="answer-typing">
          {visible}
          <span className="answer-caret" aria-hidden />
        </p>
      ) : steps.length > 1 ? (
        <ol className="answer-steps" aria-live="polite">
          {steps.map((step, index) => (
            <li key={`${index}-${step}`}>
              <InlineText text={step} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="answer-single" aria-live="polite">
          <InlineText text={answer.nextStep} />
        </p>
      )}

      {!typing && relatedLinks.length > 0 ? (
        <ul className="ask-related" aria-label="站内相关阅读">
          {relatedLinks.map((item) => (
            <li key={item.url}>
              <Link
                to={item.url}
                state={makeAskBrowseState()}
                className="ask-related-link"
                onClick={(event) => {
                  const titleEl =
                    event.currentTarget.querySelector<HTMLElement>('.ask-related-title');
                  handleTransitionLinkClick(event, navigate, item.url, {
                    state: makeAskBrowseState(),
                    sourceElement: titleEl,
                  });
                }}
              >
                <ArrowUpRight size={14} aria-hidden />
                <span className="ask-related-title">{item.title}</span>
              </Link>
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
            onClick={handleCopy}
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
