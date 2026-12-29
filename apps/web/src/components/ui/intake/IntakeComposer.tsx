/**
 * IntakeComposer — 问（/tools）书写卡：随字数贴合生长，Enter 发送（输入法防误发），Esc / 停止可随时收回。
 */
import { CLUE_BODY_MAX_LENGTH } from '@walker/shared/assistant';
import { ArrowUp, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useImeEnterGuard } from '../../../hooks/useUxGuard';
import { useI18n } from '../../../i18n/context';
import { trackJourneyAct } from '../../../shared/journey-probe';

export const INTAKE_IME_GUARD_MS = 30;

export type IntakeComposerProps = {
  draft: string;
  draftOk: boolean;
  loading: boolean;
  verifying?: boolean;
  hasTurns?: boolean;
  externalNotice?: string | null;
  onRetryVerify?: () => void;
  turnstileSlot?: ReactNode;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
};

export function IntakeComposer({
  draft,
  draftOk,
  loading,
  verifying = false,
  hasTurns = false,
  externalNotice = null,
  onRetryVerify,
  turnstileSlot,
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
  const { compositionProps, isImeEnter } = useImeEnterGuard<HTMLTextAreaElement>({
    guardMs: INTAKE_IME_GUARD_MS,
  });

  useEffect(() => {
    if (draftOk && hint) setHint(null);
  }, [draftOk, hint]);

  const busy = loading || verifying;

  const trySend = () => {
    if (busy) return;
    if (draft.trim().length > CLUE_BODY_MAX_LENGTH) {
      setHint(`问题请控制在 ${CLUE_BODY_MAX_LENGTH} 字以内`);
      textareaRef.current?.focus();
      return;
    }
    if (!draftOk) {
      setHint(t.ask.composerEmptyHint);
      textareaRef.current?.focus();
      return;
    }
    setHint(null);
    onSend();
  };

  const activeHint = hint ?? externalNotice;
  const showCharCount = draft.length >= 320;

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
        maxLength={CLUE_BODY_MAX_LENGTH}
        readOnly={busy}
        aria-busy={busy || undefined}
        aria-invalid={activeHint ? 'true' : undefined}
        aria-describedby={activeHint ? hintId : undefined}
        placeholder={
          verifying
            ? '正在完成安全验证…'
            : loading
              ? t.ask.composerLoadingPlaceholder
              : hasTurns
                ? t.ask.composerFollowUpPlaceholder
                : t.ask.composerInitialPlaceholder
        }
        {...compositionProps}
        onFocus={() => trackJourneyAct('ask_focus', { surface: 'tools' })}
        onChange={(event) => {
          if (busy) return;
          if (hint) setHint(null);
          onDraftChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && loading) {
            event.preventDefault();
            onStop?.();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !isImeEnter(event)) {
            event.preventDefault();
            trySend();
          }
        }}
      />
      <div className="ask-composer-foot">
        {activeHint ? (
          <div className="ask-hint-row">
            <p id={hintId} className="field-hint" role="alert">
              {activeHint}
            </p>
            {onRetryVerify && !hint ? (
              <button
                type="button"
                className="quiet-btn ask-verify-retry"
                onClick={onRetryVerify}
              >
                重试验证
              </button>
            ) : null}
          </div>
        ) : null}
        {turnstileSlot}
        {showCharCount ? (
          <span className="meta ask-char-count">
            {draft.length}/{CLUE_BODY_MAX_LENGTH}
          </span>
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
            disabled={verifying}
          >
            <ArrowUp size={15} aria-hidden />
            <span>{verifying ? '验证中…' : t.ask.send}</span>
          </button>
        )}
      </div>
    </form>
  );
}
