/**
 * IntakeChatThread — 问（/tools）对话流：实时 SSE 流式渲染 + Markdown 排版 + 站内延伸与追问建议。
 */
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { useMemo } from 'react';
import type { IntakeChatTurn, IntakeRelatedPost } from '../../../hooks/useIntakeChat';
import { useCopyFeedback } from '../../../hooks/useCopyFeedback';
import { dualEntry } from '../../../shared/dual-entry';
import { trackJourneyAct } from '../../../shared/journey-probe';
import { WEB_ROUTES } from '../../../shared/routes';
import { BrowseLink, postHref } from '../../paper/EntryList';
import { SafeMarkdown } from '../SafeMarkdown';

export type IntakeChatThreadProps = {
  turns: readonly IntakeChatTurn[];
  onSendQuickReply?: (text: string) => void;
  loading?: boolean;
};

const COPY_RESET_MS = 2200;
const ASK_BROWSE_RETURN = { href: WEB_ROUTES.ask, label: dualEntry.ask.label } as const;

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
  const { isCopied, copy } = useCopyFeedback(COPY_RESET_MS);
  const copied = isCopied('intake-answer');

  const relatedLinks = useMemo(() => {
    const items: IntakeRelatedPost[] = [];
    const seen = new Set<string>();
    const seenTitles = new Set<string>();
    const pushItem = (item: IntakeRelatedPost) => {
      const urlKey = item.url.replace(/\/+$/, '') || '/';
      const titleKey = item.title.trim().toLowerCase();
      if (seen.has(urlKey) || seenTitles.has(titleKey) || items.length >= 3) return;
      seen.add(urlKey);
      seenTitles.add(titleKey);
      items.push(item);
    };
    for (const cite of answer.citations ?? []) {
      pushItem({ title: cite.title || cite.slug, url: postHref(cite.slug) });
    }
    if (answer.suggestedSlug) {
      pushItem({ title: answer.suggestedTitle || answer.suggestedSlug, url: postHref(answer.suggestedSlug) });
    }
    for (const post of turn.relatedPosts ?? []) {
      pushItem(post);
    }
    return items.slice(0, 3);
  }, [answer.citations, answer.suggestedSlug, answer.suggestedTitle, turn.relatedPosts]);

  return (
    <div className="ask-reply chat-answer">
      <SafeMarkdown content={answer.nextStep} />

      {relatedLinks.length > 0 ? (
        <ul className="ask-related" aria-label="站内相关阅读">
          {relatedLinks.map((item) => (
            <li
              key={item.url}
              onClick={() => trackJourneyAct('citation_click', { surface: 'tools', target: item.url })}
            >
              <BrowseLink
                to={item.url}
                fromBrowse={ASK_BROWSE_RETURN}
                className="ask-related-link"
              >
                <ArrowUpRight size={14} aria-hidden />
                <span className="ask-related-title">{item.title}</span>
              </BrowseLink>
            </li>
          ))}
        </ul>
      ) : null}

      {isLatest && answer.quickReplies?.length ? (
        <div className="ask-followups" role="group" aria-label="追问建议">
          {answer.quickReplies.map((reply, idx) => (
            <button
              key={idx}
              type="button"
              className="ask-followup-chip"
              disabled={loading}
              onClick={() => {
                trackJourneyAct('ask_starter_pick', { surface: 'tools', label: reply });
                onSendQuickReply?.(reply);
              }}
            >
              {reply}
            </button>
          ))}
        </div>
      ) : null}

      <div className="ask-reply-foot">
        <button type="button" className="quiet-btn ask-copy-btn" onClick={() => void copy(answer.nextStep, 'intake-answer')}>
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
        {turn.degradedNotice ? <span className="meta ask-degraded-note">{turn.degradedNotice}</span> : null}
      </div>
    </div>
  );
}

export function IntakeChatThread({ turns, onSendQuickReply, loading = false }: IntakeChatThreadProps) {
  return (
    <div className="ask-thread assistant-thread">
      {turns.map((turn, index) => {
        const isLast = index === turns.length - 1;
        return (
          <article key={turn.id} className="ask-turn">
            <p className="assistant-msg assistant-msg-user ask-question">{turn.body}</p>
            {turn.answer ? (
              <AskReplyItem turn={turn} isLatest={isLast} loading={loading} onSendQuickReply={onSendQuickReply} />
            ) : turn.error ? (
              <p className="alert-fail" role="alert">{turn.error}</p>
            ) : turn.streamingText ? (
              <div className="ask-reply chat-answer">
                <SafeMarkdown content={turn.streamingText} streaming />
              </div>
            ) : (
              <p className="ask-pending" aria-live="polite">
                <span className="ask-pending-dot" aria-hidden />
                <span>正在翻看站内笔记并思考…</span>
              </p>
            )}
          </article>
        );
      })}
    </div>
  );
}
