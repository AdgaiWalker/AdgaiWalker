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
import { isValidAssistantBody } from '@walker/shared/assistant';
import { getBrowseItems, useContentRevision } from '../../content';
import { useBodiesRevision } from '../../lib/content-events';
import { useAssistant } from '../../hooks/useAssistant';
import { useContentSearch } from '../../hooks/useContentSearch';
import { useImeEnterGuard } from '../../hooks/useUxGuard';
import { useI18n } from '../../i18n/context';
import { trackJourneyAct } from '../../shared/journey-probe';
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
  const { t, path } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const assistantInputRef = useRef<HTMLTextAreaElement>(null);
  const focusTimerRef = useRef<number | null>(null);
  const { composing, compositionProps, isImeEnter } = useImeEnterGuard<HTMLInputElement>({
    onCompositionEnd: (e) => onQueryChange(e.currentTarget.value),
  });
  const { query, hits, searched, onQueryChange } = useContentSearch(open, composing);
  const [mode, setMode] = useState<'search' | 'assistant'>('search');
  const [draft, setDraft] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [lastAsked, setLastAsked] = useState('');
  const { messages, loading, streaming, error, send, stop, reset } = useAssistant(OMNIBAR_ASSISTANT_CONTEXT);
  const stopRef = useRef(stop);
  stopRef.current = stop;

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
      trackJourneyAct('search_open', { surface: 'omnibar' });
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
    void stopRef.current();
    if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open, scheduleInputFocus]);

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

  const ask = (text: string) => {
    const trimmed = text.trim();
    if (!isValidAssistantBody(trimmed)) return false;
    setLastAsked(trimmed);
    setMode('assistant');
    void send(trimmed);
    return true;
  };

  const openHit = (url: string) => {
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    onClose();
    navigate(path(url), {
      state: { fromBrowse: { href: `${location.pathname}${location.search}`, label: t.omnibar.searchFromLabel, scrollY } },
    });
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === 'ArrowDown' && hits.length > 0) {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % hits.length);
    } else if (e.key === 'ArrowUp' && hits.length > 0) {
      e.preventDefault();
      setSelectedIndex((i) => (i <= 0 ? hits.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      if (isImeEnter(e)) return;
      e.preventDefault();
      const target = selectedIndex >= 0 ? hits[selectedIndex] : hits.length === 1 ? hits[0] : null;
      if (target) openHit(target.url);
      else if (hits.length === 0 && isValidAssistantBody(query)) ask(query);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const [fallbackBodies, setFallbackBodies] = useState<Record<string, string> | null>(null);
  const contentRev = useContentRevision();
  const bodiesRev = useBodiesRevision();
  useEffect(() => {
    if (!error || !lastAsked) return;
    let cancelled = false;
    void import('../../content-bodies').then(({ getAllPostBodies }) => {
      if (!cancelled) setFallbackBodies(getAllPostBodies());
    });
    return () => { cancelled = true; };
  }, [error, lastAsked, bodiesRev]);

  const fallbackHits = useMemo(() => {
    if (!error || !lastAsked) return [];
    const items = getBrowseItems();
    if (!fallbackBodies) return searchContentItems(items, lastAsked, 4, 'title-summary');
    const hydrated = items.map((item) =>
      item.body ? item : { ...item, body: fallbackBodies[item.slug] ?? '' },
    );
    return searchContentItems(hydrated, lastAsked, 4, 'full');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, lastAsked, fallbackBodies, contentRev]);
  const canAsk = isValidAssistantBody(query);

  return (
    <dialog ref={dialogRef} closedby="any" className="omnibar-dialog" aria-label={t.omnibar.dialogAria} onCancel={(e) => { e.preventDefault(); onClose(); }} onClose={onClose}>
      <div className="omnibar-surface">
        {mode === 'assistant' ? (
          <>
            <div className="omnibar-bar">
              <button type="button" className="quiet-btn" onClick={() => { setMode('search'); scheduleInputFocus(); }}>
                <ArrowLeft size={14} aria-hidden /> {t.omnibar.searchBack}
              </button>
              <div className="omnibar-bar-actions">
                {messages.length > 0 ? <button type="button" className="quiet-btn" onClick={() => { trackJourneyAct('ask_reset', { surface: 'omnibar' }); reset(); setDraft(''); }}>{t.omnibar.clear}</button> : null}
                <button type="button" className="omnibar-close" aria-label={t.omnibar.close} onClick={onClose}><X size={16} aria-hidden /></button>
              </div>
            </div>
            <Suspense fallback={<p className="meta">{t.omnibar.preparing}</p>}>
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
              <div className="omnibar-degrade" role="region" aria-label={t.omnibar.relatedReadingAria}>
                {fallbackHits.length > 0 ? (
                  <>
                    <p className="rail-label">{t.omnibar.readFirst}</p>
                    <ul className="entry-list">
                      {fallbackHits.map((item) => (
                        <li key={item.url}>
                          <Link to={path(item.url)} className="entry" onClick={(e) => { e.preventDefault(); openHit(item.url); }}>
                            <span className="entry-title">{item.title}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {lastAsked ? (
                  <Link to={path(`${WEB_ROUTES.ask}?q=${encodeURIComponent(lastAsked)}`)} className="omnibar-fallback-link" onClick={onClose}>
                    {t.omnibar.goToAsk}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="omnibar-head">
              <input
                ref={inputRef} type="search" className="omnibar-input" placeholder={t.omnibar.inputPlaceholder} aria-label={t.omnibar.inputAria}
                value={query}
                {...compositionProps}
                onChange={(e) => { setSelectedIndex(-1); onQueryChange(e.target.value); }}
                onKeyDown={handleKeyDown}
              />
              <button type="button" className="omnibar-close" aria-label={t.omnibar.close} onClick={onClose}><X size={16} aria-hidden /></button>
            </div>
            {hits.length > 0 ? (
              <ul className="omnibar-list" role="listbox" aria-label={t.omnibar.resultsAria}>
                {hits.map((h, idx) => (
                  <li key={h.url} className={idx === selectedIndex ? 'is-selected' : undefined}>
                    <Link to={path(h.url)} className="omnibar-hit" onClick={(e) => { e.preventDefault(); openHit(h.url); }}>{h.title}</Link>
                  </li>
                ))}
              </ul>
            ) : searched && query.trim() ? <p className="meta omnibar-empty">{t.omnibar.noMatch}</p> : null}
            {canAsk ? (
              <button type="button" className="omnibar-ask-btn" onClick={() => { ask(query); }}>
                <MessageCircle size={14} aria-hidden />
                <span>{t.omnibar.askPrefix}{query.trim()}</span>
                <CornerDownLeft size={13} className="omnibar-enter" aria-hidden />
              </button>
            ) : null}
          </>
        )}
      </div>
    </dialog>
  );
}
