import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, MessageCircle } from 'lucide-react';
import { publicApi } from '../../api/public-api';
import {
  isValidAssistantBody,
  type AssistantInteractionEvent,
  type AssistantInteractionFeedback,
  type PublicPlacementManifest,
} from '@walker/shared/assistant';
import { useAssistant } from '../../hooks/useAssistant';
import { trackJourneyAct } from '../../shared/journey-probe';
import { AssistantThread } from './AssistantThread';

const PLACEMENT_KEY = 'post-detail';

export function ArticleAssistantPanel({ slug, initialAsk }: { slug: string; initialAsk?: string }) {
  const [manifest, setManifest] = useState<PublicPlacementManifest | null>(null);
  const [manifestLoading, setManifestLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [draft, setDraft] = useState('');
  const defaultMember = manifest?.members[0] ?? null;
  const assistantContext = useMemo(() => ({
    placementKey: PLACEMENT_KEY,
    scopeSlug: slug,
    memberKey: manifest?.available && manifest.aiEnabled ? defaultMember?.key ?? null : null,
    deploymentGeneration: manifest?.available && manifest.aiEnabled ? manifest.generation : null,
    member: manifest?.aiEnabled && defaultMember ? { name: defaultMember.name, revision: defaultMember.revision } : null,
  }), [slug, manifest, defaultMember]);
  const { messages, loading, streaming, error, activeMessageId, stopPending, send, stop, reset, restoreHistory } = useAssistant(assistantContext);
  const initialSentRef = useRef(false);

  useEffect(() => {
    initialSentRef.current = false;
  }, [slug]);

  useEffect(() => {
    if (!initialAsk || initialSentRef.current || manifestLoading || historyLoading) return;
    initialSentRef.current = true;
    void send(initialAsk);
  }, [initialAsk, manifestLoading, historyLoading, send]);

  const trackInteraction = useCallback((event: AssistantInteractionEvent, extra: {
    memberKey?: string;
    messageId?: string;
    targetSlug?: string;
    feedback?: AssistantInteractionFeedback;
  } = {}) => {
    void publicApi.assistantInteraction({
      schemaVersion: 1,
      eventId: globalThis.crypto.randomUUID(),
      event,
      placementKey: PLACEMENT_KEY,
      scopeSlug: slug,
      occurredAt: new Date().toISOString(),
      ...extra,
    }).catch(() => undefined);
  }, [slug]);

  useEffect(() => {
    let current = true;
    trackInteraction('expose');
    setManifest(null);
    setManifestLoading(true);
    setHistoryLoading(true);
    void Promise.allSettled([
      publicApi.assistantPlacement(PLACEMENT_KEY, slug),
      publicApi.assistantHistory(PLACEMENT_KEY, slug),
    ]).then(([manifestResult, historyResult]) => {
      if (!current) return;
      if (manifestResult.status === 'fulfilled') setManifest(manifestResult.value);
      if (historyResult.status === 'fulfilled') restoreHistory(historyResult.value);
      setManifestLoading(false);
      setHistoryLoading(false);
    });
    return () => { current = false; };
  }, [slug, restoreHistory, trackInteraction]);

  const togglePanel = () => {
    const nextOpen = !panelOpen;
    setPanelOpen(nextOpen);
    trackInteraction(
      nextOpen ? 'open' : 'close',
      manifest?.available && manifest.aiEnabled && defaultMember ? { memberKey: defaultMember.key } : {},
    );
  };

  const submit = () => {
    const text = draft;
    if (!text.trim() || loading || manifestLoading || historyLoading) return;
    setDraft('');
    void send(text);
  };

  const askExample = (example: string) => {
    if (loading || manifestLoading || historyLoading) return;
    setDraft('');
    void send(example);
  };

  return (
    <section className="article-assistant" aria-labelledby="article-assistant-title">
      <header className="article-assistant-head">
        <MessageCircle size={18} aria-hidden="true" />
        <div className="article-assistant-heading">
          <h2 id="article-assistant-title">围绕本文提问</h2>
        </div>
        {messages.length > 0 ? (
          <button
            type="button"
            className="btn-ghost article-assistant-reset"
            disabled={loading || stopPending}
            onClick={() => {
              trackJourneyAct('ask_reset', { surface: 'article', slug });
              reset();
            }}
          >
            重新开始
          </button>
        ) : null}
        <button
          type="button"
          className="article-assistant-toggle"
          aria-label={panelOpen ? '收起助手' : '展开助手'}
          aria-expanded={panelOpen}
          aria-controls={`article-assistant-body-${slug}`}
          onClick={togglePanel}
        >
          {panelOpen ? <ChevronUp size={17} aria-hidden="true" /> : <ChevronDown size={17} aria-hidden="true" />}
          {panelOpen ? '收起' : '展开'}
        </button>
      </header>

      {panelOpen ? <div id={`article-assistant-body-${slug}`}>
      <AssistantThread
        idPrefix={`article-assistant-${slug}`}
        surface="article"
        scopeSlug={slug}
        compact
        assistantName={manifest?.aiEnabled ? defaultMember?.name ?? '规则助手' : '规则助手'}
        disabled={manifestLoading || historyLoading}
        draft={draft}
        draftOk={isValidAssistantBody(draft)}
        loading={loading}
        stopPending={stopPending}
        stopAvailable={Boolean(manifest?.aiEnabled && activeMessageId)}
        streaming={streaming}
        error={error}
        messages={messages}
        onDraftChange={setDraft}
        onSubmit={submit}
        onAskExample={askExample}
        onCitationClick={(messageId, targetSlug) => trackInteraction('citation-click', { messageId, targetSlug })}
        onFeedback={(messageId, feedback) => trackInteraction('feedback', { messageId, feedback })}
        onStop={stop}
      />
      </div> : null}
    </section>
  );
}
