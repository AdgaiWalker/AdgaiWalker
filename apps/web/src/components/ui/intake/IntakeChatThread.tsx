/**
 * IntakeChatThread — 问（/tools）对话流：Codex 风格实时工具轨迹 + 流式渲染 + Intelligent UI v1/v2 交错段落。
 */
import {
  collectCitationsFromUiBlock,
  type IntakeReplySegment,
  type IntakeToolTraceItem,
} from '@walker/shared/assistant';
import { AlertCircle, ArrowUpRight, Check, ChevronDown, Copy } from 'lucide-react';
import { useMemo, useState } from 'react';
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

function ToolTraceTimeline({
  items,
  streaming,
}: {
  items: readonly IntakeToolTraceItem[];
  streaming: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;

  if (streaming) {
    return (
      <div className="ask-trace is-live" aria-live="polite">
        <ul className="ask-trace-list">
          {items.map((item, idx) => (
            <li key={item.id ?? `${item.tool}-${idx}`} className={`ask-trace-item is-${item.status}`}>
              <span className="ask-trace-icon" aria-hidden>
                {item.status === 'running' ? (
                  <span className="ask-pending-dot" />
                ) : item.status === 'error' ? (
                  <AlertCircle size={12} />
                ) : (
                  <Check size={12} />
                )}
              </span>
              <span className="ask-trace-label">{item.label}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const okCount = items.filter((item) => item.status === 'ok').length;
  const errorCount = items.filter((item) => item.status === 'error').length;
  const settledSummary =
    okCount > 0 && errorCount === 0
      ? `已查证 ${okCount} 项站内资料`
      : okCount > 0 && errorCount > 0
        ? `已查证 ${okCount} 项站内资料（${errorCount} 项未完成）`
        : errorCount > 0
          ? `${errorCount} 项检索未完成`
          : `已记录 ${items.length} 条状态`;

  return (
    <div className="ask-trace is-settled">
      <button
        type="button"
        className="ask-trace-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        {okCount > 0 && errorCount === 0 ? (
          <Check size={12} aria-hidden className="ask-trace-check" />
        ) : (
          <AlertCircle size={12} aria-hidden className="ask-trace-error-icon" />
        )}
        <span>{settledSummary}</span>
        <ChevronDown
          size={13}
          aria-hidden
          className={`iui-chevron${expanded ? ' is-open' : ''}`}
        />
      </button>
      {expanded ? (
        <ul className="ask-trace-list is-collapsed-body">
          {items.map((item, idx) => (
            <li key={item.id ?? `${item.tool}-${idx}`} className={`ask-trace-item is-${item.status}`}>
              <span className="ask-trace-icon" aria-hidden>
                {item.status === 'ok' ? (
                  <Check size={12} />
                ) : item.status === 'error' ? (
                  <AlertCircle size={12} />
                ) : (
                  <span className="ask-pending-dot" />
                )}
              </span>
              <span className="ask-trace-label">{item.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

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

  const traceItems: readonly IntakeToolTraceItem[] = answer
    ? (answer.toolTrace ?? [])
    : (turn.streamingTrace ?? []);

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
      {traceItems.length > 0 ? (
        <ToolTraceTimeline items={traceItems} streaming={streaming} />
      ) : null}

      {renderReplySegments(turn.id, segments, { streaming, loading, onSendQuickReply })}

      {streaming && turn.statusText && traceItems.length === 0 ? (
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
          turn.streamingText ||
          (turn.streamingTrace && turn.streamingTrace.length > 0),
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
