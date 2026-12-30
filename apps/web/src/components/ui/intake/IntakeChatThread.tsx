/**
 * IntakeChatThread — 问（/tools）对话流：实时 SSE 流式渲染 + Intelligent UI 交错段落 + 站内延伸与追问建议。
 */
import { collectCitationsFromUiBlock, type IntakeReplySegment } from '@walker/shared/assistant';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { useMemo } from 'react';
import type { IntakeChatTurn, IntakeRelatedPost } from '../../../hooks/useIntakeChat';
import { useCopyFeedback } from '../../../hooks/useCopyFeedback';
import { buildClubDiscussUrl } from '../../../shared/cuspnow-auth';
import { dualEntry } from '../../../shared/dual-entry';
import { trackJourneyAct } from '../../../shared/journey-probe';
import { WEB_ROUTES } from '../../../shared/routes';
import { BrowseLink, postHref } from '../../paper/EntryList';
import { IntelligentUiRenderer } from '../intelligent/IntelligentUiRenderer';
import { SafeMarkdown } from '../SafeMarkdown';

export type IntakeChatThreadProps = {
  turns: readonly IntakeChatTurn[];
  onSendQuickReply?: (text: string) => void;
  loading?: boolean;
  clubOrigin?: string | null;
};

const COPY_RESET_MS = 2200;
const ASK_BROWSE_RETURN = { href: WEB_ROUTES.ask, label: dualEntry.ask.label } as const;

function renderReplySegments(
  turnId: string,
  segments: readonly IntakeReplySegment[],
  options: { streaming: boolean; loading: boolean; onSendQuickReply?: (text: string) => void },
) {
  let mdIndex = 0;
  return segments.map((seg) => {
    if (seg.type === 'ui') {
      return (
        <IntelligentUiRenderer
          key={`${turnId}:ui:${seg.block.id}`}
          block={seg.block}
          disabled={options.loading}
          onAsk={options.onSendQuickReply}
        />
      );
    }
    const key = `${turnId}:md:${mdIndex}`;
    mdIndex += 1;
    return <SafeMarkdown key={key} content={seg.text} streaming={options.streaming} />;
  });
}

function AskReplyItem({
  turn,
  isLatest,
  loading,
  onSendQuickReply,
  clubOrigin,
}: {
  turn: IntakeChatTurn;
  isLatest: boolean;
  loading: boolean;
  onSendQuickReply?: (text: string) => void;
  clubOrigin?: string | null;
}) {
  const answer = turn.answer;
  const streaming = !answer;
  const { isCopied, copy } = useCopyFeedback(COPY_RESET_MS);
  const copied = isCopied('intake-answer');

  const segments: readonly IntakeReplySegment[] = answer
    ? answer.segments && answer.segments.length > 0
      ? answer.segments
      : [{ type: 'markdown', text: answer.nextStep }]
    : turn.streamingSegments && turn.streamingSegments.length > 0
      ? turn.streamingSegments
      : turn.streamingText
        ? [{ type: 'markdown', text: turn.streamingText }]
        : [];

  const relatedLinks = useMemo(() => {
    if (!answer) return [];
    const inlineSlugs = new Set<string>();
    for (const seg of segments) {
      if (seg.type === 'ui') {
        for (const cite of collectCitationsFromUiBlock(seg.block)) {
          inlineSlugs.add(cite.slug);
        }
      }
    }
    const items: IntakeRelatedPost[] = [];
    const seen = new Set<string>();
    const seenTitles = new Set<string>();
    const pushItem = (item: IntakeRelatedPost, slug?: string) => {
      if (slug && inlineSlugs.has(slug)) return;
      const urlKey = item.url.replace(/\/+$/, '') || '/';
      const titleKey = item.title.trim().toLowerCase();
      if (seen.has(urlKey) || seenTitles.has(titleKey) || items.length >= 3) return;
      seen.add(urlKey);
      seenTitles.add(titleKey);
      items.push(item);
    };
    for (const cite of answer.citations ?? []) {
      pushItem({ title: cite.title || cite.slug, url: postHref(cite.slug) }, cite.slug);
    }
    if (answer.suggestedSlug) {
      pushItem(
        { title: answer.suggestedTitle || answer.suggestedSlug, url: postHref(answer.suggestedSlug) },
        answer.suggestedSlug,
      );
    }
    for (const post of turn.relatedPosts ?? []) {
      pushItem(post);
    }
    return items.slice(0, 3);
  }, [answer, segments, turn.relatedPosts]);

  return (
    <div className="ask-reply chat-answer">
      {renderReplySegments(turn.id, segments, { streaming, loading, onSendQuickReply })}

      {streaming && turn.statusText ? (
        <p className="ask-pending" aria-live="polite">
          <span className="ask-pending-dot" aria-hidden />
          <span>{turn.statusText}</span>
        </p>
      ) : null}

      {answer && relatedLinks.length > 0 ? (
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

      {answer && isLatest && answer.quickReplies?.length ? (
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

      {answer ? (
        <div className="ask-reply-foot">
          <button type="button" className="quiet-btn ask-copy-btn" onClick={() => void copy(answer.nextStep, 'intake-answer')}>
            {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
          {clubOrigin ? (
            <a
              className="quiet-btn ask-club-btn"
              href={buildClubDiscussUrl(clubOrigin, turn.body, answer.nextStep)}
            >
              <ArrowUpRight size={13} aria-hidden />
              <span>发到社区继续讨论</span>
            </a>
          ) : null}
          {turn.degradedNotice ? <span className="meta ask-degraded-note">{turn.degradedNotice}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function IntakeChatThread({ turns, onSendQuickReply, loading = false, clubOrigin }: IntakeChatThreadProps) {
  return (
    <div className="ask-thread assistant-thread">
      {turns.map((turn, index) => {
        const isLast = index === turns.length - 1;
        const hasReply = Boolean(
          turn.answer ||
          (turn.streamingSegments && turn.streamingSegments.length > 0) ||
          turn.streamingText,
        );
        return (
          <article key={turn.id} className="ask-turn">
            <p className="assistant-msg assistant-msg-user ask-question">{turn.body}</p>
            {turn.error ? (
              <p className="alert-fail" role="alert">{turn.error}</p>
            ) : hasReply ? (
              <AskReplyItem
                turn={turn}
                isLatest={isLast}
                loading={loading}
                onSendQuickReply={onSendQuickReply}
                clubOrigin={clubOrigin}
              />
            ) : (
              <p className="ask-pending" aria-live="polite">
                <span className="ask-pending-dot" aria-hidden />
                <span>{turn.statusText || '正在翻看站内笔记并思考…'}</span>
              </p>
            )}
          </article>
        );
      })}
    </div>
  );
}
