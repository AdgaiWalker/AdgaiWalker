/**
 * ArticleEnd — 文末收口：读后反馈 + 赞 + 复制链接 → 系列上下篇 → 文末回邮卡（寄出后原地打开围绕这篇的问答）→ 相连。
 */
import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Heart, Link2 } from 'lucide-react';
import type { BacklinkEntry, ContentItem } from '../../content';
import { useContentFeedback } from '../../hooks/useContentFeedback';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { useLike } from '../../hooks/useLike';
import { useI18n } from '../../i18n/context';
import { applyTranslationToEntry, useLocaleTranslations } from '../../i18n/translations';
import { useRiverConfluence } from '../../lib/river-confluence';
import type { SeriesNeighbors } from '../../shared/content-series';
import { dualEntry } from '../../shared/dual-entry';
import { ContentFeedback } from '../ui/ContentFeedback';
import { AskPostcard } from '../paper/AskPostcard';
import { EntryList, postHref, shortDate } from '../paper/EntryList';

export function LikeButton({
  count,
  busy = false,
  error = null,
  onLike,
}: {
  count: number | null;
  busy?: boolean;
  error?: string | null;
  onLike: () => void;
}) {
  const { t } = useI18n();
  return (
    <div>
      <button type="button" className="btn-ghost" disabled={busy} aria-busy={busy || undefined} onClick={onLike}>
        <Heart size={15} />
        {t.post.likeLabel} {count === null ? '…' : count}
      </button>
      {error ? <span className="meta"> · {error}</span> : null}
    </div>
  );
}

const ArticleAssistantPanel = lazy(() =>
  import('../ui/ArticleAssistantPanel').then((m) => ({ default: m.ArticleAssistantPanel })),
);
const ArticleLocalGraph = lazy(() =>
  import('./ArticleLocalGraph').then((m) => ({ default: m.ArticleLocalGraph })),
);

type Props = {
  post: ContentItem;
  neighbors: SeriesNeighbors;
  backlinks?: readonly BacklinkEntry[];
  outgoing?: readonly ContentItem[];
  related?: readonly ContentItem[];
};

function CopyLinkButton() {
  const { t } = useI18n();
  const { isCopied, copy } = useCopyFeedback(1800);
  const copied = isCopied('article-link');
  return (
    <button
      type="button"
      className="quiet-btn"
      onClick={() => void copy(window.location.href, 'article-link')}
    >
      {copied ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
      {copied ? t.post.copied : t.post.copyLink}
    </button>
  );
}

export function ArticleEnd({ post, neighbors, backlinks = [], outgoing, related = [] }: Props) {
  const { locale, t } = useI18n();
  const translations = useLocaleTranslations(locale);
  const like = useLike(`${dualEntry.browse.path}/${post.slug}`);
  const feedback = useContentFeedback(post.slug);
  const confluence = useRiverConfluence(post.slug, locale);
  const [pendingAsk, setPendingAsk] = useState<{ slug: string; text: string } | null>(null);
  const [graphOpen, setGraphOpen] = useState(false);
  const outgoingList = (outgoing ?? related).map((item) => applyTranslationToEntry(item, translations));
  const localizedBacklinks = backlinks.map((entry) => ({
    ...entry,
    post: applyTranslationToEntry(entry.post, translations),
  }));
  const prevNeighbor = neighbors.prev ? applyTranslationToEntry(neighbors.prev, translations) : null;
  const nextNeighbor = neighbors.next ? applyTranslationToEntry(neighbors.next, translations) : null;
  const hasLocalGraph = backlinks.length + outgoingList.length >= 2;

  return (
    <footer className="article-end">
      <div className="article-actions">
        <ContentFeedback
          done={feedback.done}
          error={feedback.error}
          note={feedback.note}
          pendingSignal={feedback.pendingSignal}
          busy={feedback.busy}
          onSelectUseful={feedback.onSelectUseful}
          onSelectNeedsMore={feedback.onSelectNeedsMore}
          onSelectOutdated={feedback.onSelectOutdated}
          onNoteChange={feedback.onNoteChange}
          onSubmitPending={feedback.onSubmitPending}
        />
        <div className="article-actions-side">
          <LikeButton count={like.count} busy={like.busy} error={like.error} onLike={like.onLike} />
          <CopyLinkButton />
          {post.aiUsePolicy?.readable ? (
            <a
              href={`${dualEntry.browse.path}/${encodeURIComponent(post.slug)}/index.md`}
              className="quiet-btn article-md-link"
              target="_blank"
              rel="noreferrer"
            >
              {t.post.rawMarkdown}
            </a>
          ) : null}
        </div>
      </div>

      {confluence ? (
        <p className="article-confluence">
          <a href={confluence.localizedUrl} target="_blank" rel="noreferrer">
            {t.post.riverConfluenceLabel(confluence.localizedGroupPath.join(' / '))} ↗
          </a>
        </p>
      ) : null}

      <aside className="article-license" aria-label={t.post.licenseAria}>
        <p>
          {t.post.licensePrefix}
          <a
            href="https://creativecommons.org/licenses/by-nc-sa/4.0/"
            target="_blank"
            rel="license noreferrer"
          >
            CC BY-NC-SA 4.0
          </a>
          {t.post.licenseSuffix}
          {t.post.licenseGrant}
        </p>
      </aside>

      {prevNeighbor || nextNeighbor ? (
        <nav className="series-nav" aria-label={t.post.seriesNavAria}>
          {prevNeighbor ? (
            <Link to={postHref(prevNeighbor.slug, locale)} className="series-nav-link">
              <span className="series-nav-dir">{t.post.prevPost}</span>
              <span className="series-nav-title">{prevNeighbor.title}</span>
            </Link>
          ) : (
            <span />
          )}
          {nextNeighbor ? (
            <Link to={postHref(nextNeighbor.slug, locale)} className="series-nav-link is-next">
              <span className="series-nav-dir">{t.post.nextPost}</span>
              <span className="series-nav-title">{nextNeighbor.title}</span>
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      {pendingAsk?.slug === post.slug ? (
        <Suspense fallback={<p className="meta">{t.post.opening}</p>}>
          <ArticleAssistantPanel key={post.slug} slug={post.slug} initialAsk={pendingAsk.text} />
        </Suspense>
      ) : (
        <AskPostcard onSend={(text) => setPendingAsk({ slug: post.slug, text })} />
      )}

      {hasLocalGraph ? (
        <details
          className="article-local-graph"
          onToggle={(e) => {
            if (e.currentTarget.open && !graphOpen) setGraphOpen(true);
          }}
        >
          <summary className="article-local-graph-summary">{t.post.localGraphSummary}</summary>
          {graphOpen ? (
            <div className="article-local-graph-body">
              <Suspense fallback={<p className="meta">{t.post.expanding}</p>}>
                <ArticleLocalGraph slug={post.slug} />
              </Suspense>
            </div>
          ) : null}
        </details>
      ) : null}

      {localizedBacklinks.length > 0 ? (
        <section className="article-related article-backlinks" aria-labelledby="backlinks-label">
          <p id="backlinks-label" className="rail-label">
            {t.post.backlinksTitle}
          </p>
          <ul className="entry-list backlink-list">
            {localizedBacklinks.map(({ post: source, snippet }) => (
              <li key={source.slug}>
                <Link to={postHref(source.slug, locale)} className="entry backlink-entry">
                  <span className="entry-title">{source.title}</span>
                  <span className="entry-meta">{shortDate(source.date)}</span>
                  {snippet ? <span className="entry-dek backlink-snippet">{snippet}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {outgoingList.length > 0 ? (
        <section className="article-related" aria-labelledby="related-label">
          <p id="related-label" className="rail-label">
            {t.post.relatedTitle}
          </p>
          <EntryList items={outgoingList.slice(0, 5)} />
        </section>
      ) : null}
    </footer>
  );
}
