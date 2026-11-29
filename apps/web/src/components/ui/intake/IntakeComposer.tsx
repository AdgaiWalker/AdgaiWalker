/**
 * IntakeComposer — 问（/tools）书写卡：随字数贴合生长，Enter 发送（输入法防误发），Esc / 停止可随时收回。
 */
import { ArrowUp, Square } from 'lucide-react';
import { useRef, type RefObject } from 'react';

export type IntakeComposerProps = {
  draft: string;
  draftOk: boolean;
  remaining?: number;
  minLength?: number;
  quotaMinLength?: number;
  loading: boolean;
  hasTurns?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
};

const SAFARI_IME_WINDOW_MS = 50;

export function IntakeComposer({
  draft,
  draftOk,
  loading,
  hasTurns = false,
  inputRef,
  onDraftChange,
  onSend,
  onStop,
}: IntakeComposerProps) {
  const lastCompositionEndAtRef = useRef<number | null>(null);

  return (
    <form
      className="ask-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (draftOk && !loading) onSend();
      }}
    >
      <label htmlFor="need" className="sr-only">
        描述你的卡点
      </label>
      <textarea
        id="need"
        ref={inputRef}
        rows={hasTurns ? 2 : 3}
        value={draft}
        readOnly={loading}
        aria-busy={loading || undefined}
        placeholder={
          loading
            ? '正在拆解下一步…'
            : hasTurns
              ? '接着追问，或换个卡点…'
              : '把具体场景或卡住的那一步写下来…'
        }
        onCompositionStart={() => {
          lastCompositionEndAtRef.current = null;
        }}
        onCompositionEnd={(event) => {
          // 用事件自身 timeStamp 兜底 Safari compositionend 早于确认 Enter keydown 的时序差异
          lastCompositionEndAtRef.current = event.timeStamp;
        }}
        onChange={(event) => {
          if (!loading) onDraftChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && loading) {
            event.preventDefault();
            onStop?.();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              return;
            }
            if (
              lastCompositionEndAtRef.current !== null &&
              Math.abs(event.timeStamp - lastCompositionEndAtRef.current) <
                SAFARI_IME_WINDOW_MS
            ) {
              lastCompositionEndAtRef.current = null;
              return;
            }
            if (draftOk && !loading) onSend();
          }
        }}
      />
      <div className="ask-composer-foot">
        {loading ? (
          <button
            type="button"
            className="btn-ghost ask-stop-btn"
            onClick={onStop}
          >
            <Square size={12} aria-hidden />
            <span>停止</span>
          </button>
        ) : (
          <button
            type="submit"
            className="btn-primary ask-send-btn"
            disabled={!draftOk}
          >
            <ArrowUp size={15} aria-hidden />
            <span>发送</span>
          </button>
        )}
      </div>
    </form>
  );
}
