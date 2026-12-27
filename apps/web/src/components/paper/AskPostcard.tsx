/**
 * AskPostcard — 回邮卡：不写解释文案，只靠「纸卡 + 齿孔邮票 + 信纸横线 + 寄出」让场景自明。
 * 传 onSend 时在当前页（例如文末原地展开问答）；未传时带着原话进 /tools 直接发送。
 */
import { useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Mail } from 'lucide-react';
import { isValidClueBody } from '@walker/shared/assistant';
import { useImeEnterGuard } from '../../hooks/useUxGuard';
import { useI18n } from '../../i18n/context';
import { dualEntry } from '../../shared/dual-entry';

export type AskNavigationState = { ask?: string };

export function AskPostcard({ onSend }: { onSend?: (text: string) => void } = {}) {
  const navigate = useNavigate();
  const { t, path } = useI18n();
  const fieldId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const { compositionProps, isImeEnter } = useImeEnterGuard<HTMLTextAreaElement>();
  const ok = isValidClueBody(draft.trim());

  const send = () => {
    if (!ok) {
      setHint(t.ask.postcardEmptyHint);
      inputRef.current?.focus();
      return;
    }
    setHint(null);
    const text = draft.trim();
    if (onSend) {
      onSend(text);
      return;
    }
    const state: AskNavigationState = { ask: text };
    navigate(path(dualEntry.ask.path), { state });
  };

  return (
    <section className="postcard" aria-label={t.ask.postcardAria}>
      <form
        noValidate
        className="postcard-face"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <span className="postcard-stamp" aria-hidden="true">
          <Mail size={16} strokeWidth={1.8} />
        </span>
        <label htmlFor={fieldId} className="sr-only">
          {t.ask.postcardLabel}
        </label>
        <textarea
          ref={inputRef}
          id={fieldId}
          className="postcard-input"
          rows={2}
          value={draft}
          placeholder={t.ask.postcardPlaceholder}
          aria-invalid={hint ? 'true' : undefined}
          aria-describedby={hint ? hintId : undefined}
          {...compositionProps}
          onChange={(event) => {
            if (hint) setHint(null);
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !isImeEnter(event)) {
              event.preventDefault();
              send();
            }
          }}
        />
        <div className="postcard-foot">
          {hint ? (
            <p id={hintId} className="field-hint" role="alert">
              {hint}
            </p>
          ) : null}
          <button type="submit" className="postcard-send">
            {t.ask.postcardSend}
          </button>
        </div>
      </form>
    </section>
  );
}
