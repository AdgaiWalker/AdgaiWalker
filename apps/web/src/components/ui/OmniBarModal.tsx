import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ArrowLeft, CornerDownLeft, MessageCircle, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { isValidAssistantBody } from '@walker/shared';
import { getBrowseItems } from '../../content';
import { useAssistant } from '../../hooks/useAssistant';
import { useContentSearch } from '../../hooks/useContentSearch';
import { navigateWithViewTransition } from '../../lib/view-transition';
import { trackWebEvent } from '../../lib/web-telemetry';
import { WEB_ROUTES } from '../../shared/routes';
import { searchContentItems } from '../../shared/search-content';

const AssistantThread = lazy(() =>
  import('./AssistantThread').then((m) => ({ default: m.AssistantThread })),
);
const OMNIBAR_ASSISTANT_CONTEXT = {
  placementKey: 'site-search',
  scopeSlug: 'site-public',
} as const;

export function OmniBarModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const assistantInputRef = useRef<HTMLTextAreaElement>(null);
  const focusTimerRef = useRef<number | null>(null);
  const [composing, setComposing] = useState(false);
  const { query, hits, searched, onQueryChange } = useContentSearch(open, composing);
  const [mode, setMode] = useState<'search' | 'assistant'>('search');
  const [draft, setDraft] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [lastAsked, setLastAsked] = useState('');
  const { messages, loading, streaming, error, send, stop, reset } = useAssistant(OMNIBAR_ASSISTANT_CONTEXT);

  const scheduleInputFocus = useCallback(() => {
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null;
      inputRef.current?.focus();
    }, 0);
  }, []);

  useEffect(
    () => () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      }
      setSelectedIndex(-1);
      scheduleInputFocus();
      return () => {
        if (focusTimerRef.current !== null) {
          window.clearTimeout(focusTimerRef.current);
          focusTimerRef.current = null;
        }
      };
    }
    setMode('search');
    setSelectedIndex(-1);
    stop();
    if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open, stop, scheduleInputFocus]);

  useEffect(() => {
    if (!open || 'closedBy' in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let downOutside = false;
    const onDown = (e: PointerEvent) => { downOutside = outside(e); };
    const onUp = (e: PointerEvent) => { if (downOutside && outside(e)) onClose(); };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => { dialog.removeEventListener('pointerdown', onDown); dialog.removeEventListener('pointerup', onUp); };
  }, [open, onClose]);

  useEffect(() => {
    if (!error) return;
    trackWebEvent('web.ai_graceful_degraded', { surface: 'omnibar', code: 'assistant-error' });
  }, [error]);

  const ask = (text: string) => {
    const trimmed = text.trim();
    if (!isValidAssistantBody(trimmed)) return false;
    trackWebEvent('web.omnibar_escalated_to_ai', { hasHits: hits.length > 0, queryLength: trimmed.length });
    setLastAsked(trimmed);
    setMode('assistant');
    void send(trimmed);
    return true;
  };

  const openHit = (url: string) => {
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    onClose();
    navigateWithViewTransition(navigate, url, {
      state: { fromBrowse: { href: `${location.pathname}${location.search}`, label: '搜索', scrollY } },
    });
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (composing || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' && hits.length > 0) {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % hits.length);
    } else if (e.key === 'ArrowUp' && hits.length > 0) {
      e.preventDefault();
      setSelectedIndex((i) => (i <= 0 ? hits.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = selectedIndex >= 0 ? hits[selectedIndex] : hits.length === 1 ? hits[0] : null;
      if (target) openHit(target.url);
      else if (hits.length === 0 && isValidAssistantBody(query)) ask(query);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const fallbackHits = useMemo(
    () => (error && lastAsked ? searchContentItems(getBrowseItems(), lastAsked, 4, 'full') : []),
    [error, lastAsked],
  );
  const canAsk = isValidAssistantBody(query);

  return (
    <dialog ref={dialogRef} closedby="any" className="omnibar-dialog" aria-label="搜索与问答" onCancel={(e) => { e.preventDefault(); onClose(); }} onClose={onClose}>
      <div className="omnibar-surface">
        {mode === 'assistant' ? (
          <>
            <div className="omnibar-bar">
              <button type="button" className="quiet-btn" onClick={() => { setMode('search'); scheduleInputFocus(); }}>
                <ArrowLeft size={14} aria-hidden /> 搜索
              </button>
              <div className="omnibar-bar-actions">
                {messages.length > 0 ? <button type="button" className="quiet-btn" onClick={() => { reset(); setDraft(''); }}>清空</button> : null}
                <button type="button" className="omnibar-close" aria-label="关闭" onClick={onClose}><X size={16} aria-hidden /></button>
              </div>
            </div>
            <Suspense fallback={<p className="meta">正在准备…</p>}>
              <AssistantThread
                draft={draft}
                draftOk={isValidAssistantBody(draft)}
                loading={loading}
                streaming={streaming}
                error={null}
                messages={messages}
                onDraftChange={setDraft}
                onSubmit={() => { if (ask(draft)) setDraft(''); }}
                onAskExample={(text) => { ask(text); }}
                onStop={stop}
                idPrefix="omnibar-assistant"
                compact
                inputRef={assistantInputRef}
              />
            </Suspense>
            {error ? (
              <div className="omnibar-degrade" role="region" aria-label="站内相关阅读">
                {fallbackHits.length > 0 ? (
                  <>
                    <p className="rail-label">先读这几篇</p>
                    <ul className="entry-list">
                      {fallbackHits.map((item) => (
                        <li key={item.url}>
                          <Link to={item.url} className="entry" onClick={(e) => { e.preventDefault(); openHit(item.url); }}>
                            <span className="entry-title">{item.title}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {lastAsked ? (
                  <Link to={`${WEB_ROUTES.ask}?q=${encodeURIComponent(lastAsked)}`} className="omnibar-fallback-link" onClick={onClose}>
                    去问页拆解 →
                  </Link>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="omnibar-head">
              <input
                ref={inputRef} type="search" className="omnibar-input" placeholder="搜索…" aria-label="站内搜索"
                value={query} onCompositionStart={() => setComposing(true)}
                onCompositionEnd={(e) => { setComposing(false); onQueryChange(e.currentTarget.value); }}
                onChange={(e) => { setSelectedIndex(-1); onQueryChange(e.target.value); }}
                onKeyDown={handleKeyDown}
              />
              <button type="button" className="omnibar-close" aria-label="关闭" onClick={onClose}><X size={16} aria-hidden /></button>
            </div>
            {hits.length > 0 ? (
              <ul className="omnibar-list" role="listbox" aria-label="站内匹配结果">
                {hits.map((h, idx) => (
                  <li key={h.url} className={idx === selectedIndex ? 'is-selected' : undefined}>
                    <Link to={h.url} className="omnibar-hit" onClick={(e) => { e.preventDefault(); openHit(h.url); }}>{h.title}</Link>
                  </li>
                ))}
              </ul>
            ) : searched && query.trim() ? <p className="meta omnibar-empty">没有匹配结果</p> : null}
            {canAsk ? (
              <button type="button" className="omnibar-ask-btn" onClick={() => { ask(query); }}>
                <MessageCircle size={14} aria-hidden />
                <span>问小影：{query.trim()}</span>
                <CornerDownLeft size={13} className="omnibar-enter" aria-hidden />
              </button>
            ) : null}
          </>
        )}
      </div>
    </dialog>
  );
}
