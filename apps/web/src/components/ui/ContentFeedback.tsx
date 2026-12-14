/**
 * ContentFeedback — 展示块：读后反馈（与点赞分列），无 API。
 */
import type { ContentFeedbackSignal } from '../../hooks/useContentFeedback';
import { useI18n } from '../../i18n/context';

export type { ContentFeedbackSignal };

export type ContentFeedbackProps = {
  done: boolean;
  error: string | null;
  note: string;
  /** 当前展开的档位（需补充/已过时时显示说明框） */
  pendingSignal: ContentFeedbackSignal | null;
  busy?: boolean;
  onSelectUseful: () => void;
  onSelectNeedsMore: () => void;
  onSelectOutdated: () => void;
  onNoteChange: (note: string) => void;
  onSubmitPending: () => void;
};

export function ContentFeedback({
  done,
  error,
  note,
  pendingSignal,
  busy = false,
  onSelectUseful,
  onSelectNeedsMore,
  onSelectOutdated,
  onNoteChange,
  onSubmitPending,
}: ContentFeedbackProps) {
  const { t } = useI18n();
  if (done) {
    return <p className="meta">{t.feedback.received}</p>;
  }

  const showNote = pendingSignal === 'needs-more' || pendingSignal === 'outdated';

  return (
    <div className="feedback-quiet">
      <h3>{t.feedback.prompt}</h3>
      <div className="feedback-choices">
        <button type="button" className="btn-ghost" disabled={busy} onClick={onSelectUseful}>
          {t.feedback.useful}
        </button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={onSelectNeedsMore}>
          {t.feedback.needsMore}
        </button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={onSelectOutdated}>
          {t.feedback.outdated}
        </button>
      </div>
      {showNote ? (
        <div className="feedback-note">
          <textarea
            placeholder={t.feedback.notePlaceholder}
            value={note}
            disabled={busy}
            onChange={(e) => onNoteChange(e.target.value)}
          />
          <button type="button" className="btn-ghost" disabled={busy} onClick={onSubmitPending}>
            {t.feedback.submit}
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="alert-fail" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
