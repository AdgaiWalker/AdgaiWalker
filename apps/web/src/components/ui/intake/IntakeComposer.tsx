/**
 * IntakeComposer — 问（/tools）书写卡：随字数贴合生长，Enter 发送（输入法防误发），Esc / 停止可随时收回。
 */
import { ArrowUp, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useImeEnterGuard } from '../../../hooks/useUxGuard';
import { useI18n } from '../../../i18n/context';
import { trackJourneyAct } from '../../../shared/journey-probe';

export type IntakeComposerProps = {
  draft: string;
  draftOk: boolean;
  loading: boolean;
  hasTurns?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
};

export function IntakeComposer({
  draft,
  draftOk,
  loading,
  hasTurns = false,
  inputRef: externalInputRef,
  onDraftChange,
  onSend,
  onStop,
}: IntakeComposerProps) {
  const { t } = useI18n();
  const localInputRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalInputRef ?? localInputRef;
  const hintId = useId();
  const [hint, setHint] = useState<string | null>(null);
  const { compositionProps, isImeEnter } = useImeEnterGuard<HTMLTextAreaElement>();

  useEffect(() => {
    if (draftOk && hint) setHint(null);
  }, [draftOk, hint]);

  const trySend = () => {
    if (loading) return;
    if (!draftOk) {
      setHint(t.ask.composerEmptyHint);
      textareaRef.current?.focus();
      return;
    }
    setHint(null);
    onSend();
  };

  return (
    <form
      noValidate
      className="ask-composer"
      onSubmit={(event) => {
        event.preventDefault();
        trySend();
      }}
    >
      <label htmlFor="need" className="sr-only">
        {t.ask.composerLabel}
      </label>
      <textarea
        id="need"
        ref={textareaRef}
        rows={hasTurns ? 2 : 3}
        value={draft}
        readOnly={loading}
        aria-busy={loading || undefined}
        aria-invalid={hint ? 'true' : undefined}
        aria-describedby={hint ? hintId : undefined}
        placeholder={
          loading
            ? t.ask.composerLoadingPlaceholder
            : hasTurns
              ? t.ask.composerFollowUpPlaceholder
              : t.ask.composerInitialPlaceholder
        }
        {...compositionProps}
        onFocus={() => trackJourneyAct('ask_focus', { surface: 'tools' })}
        onChange={(event) => {
          if (loading) return;
          if (hint) setHint(null);
          onDraftChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && loading) {
            event.preventDefault();
            onStop?.();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey && !isImeEnter(event)) {
            event.preventDefault();
            trySend();
          }
        }}
      />
      <div className="ask-composer-foot">
        {hint ? (
          <p id={hintId} className="field-hint" role="alert">
            {hint}
          </p>
        ) : null}
        {loading ? (
          <button
            type="button"
            className="btn-ghost ask-stop-btn"
            onClick={onStop}
          >
            <Square size={12} aria-hidden />
            <span>{t.ask.stop}</span>
          </button>
        ) : (
          <button
            type="submit"
            className="btn-primary ask-send-btn"
          >
            <ArrowUp size={15} aria-hidden />
            <span>{t.ask.send}</span>
          </button>
        )}
      </div>
    </form>
  );
}
