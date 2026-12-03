/**
 * useContentFeedback — 页/容器侧：内容反馈门面编排
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatApiError } from '../api/format-api-error';
import { publicApi, type ContentFeedbackSignal } from '../api/public-api';

export type { ContentFeedbackSignal };

export function useContentFeedback(contentId: string) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [pendingSignal, setPendingSignal] =
    useState<ContentFeedbackSignal | null>(null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const contentIdRef = useRef(contentId);
  contentIdRef.current = contentId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    busyRef.current = false;
    setDone(false);
    setError(null);
    setNote('');
    setPendingSignal(null);
    setBusy(false);
  }, [contentId]);

  const submit = useCallback(
    async (sig: ContentFeedbackSignal, noteText: string) => {
      if (busyRef.current) return;
      const reqId = contentId;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      try {
        await publicApi.contentFeedback({
          contentId: reqId,
          signal: sig,
          note: sig === 'useful' ? undefined : noteText,
        });
        if (mountedRef.current && contentIdRef.current === reqId) setDone(true);
      } catch (e) {
        if (mountedRef.current && contentIdRef.current === reqId) setError(formatApiError(e));
      } finally {
        busyRef.current = false;
        if (mountedRef.current && contentIdRef.current === reqId) setBusy(false);
      }
    },
    [contentId],
  );

  const onSelectUseful = useCallback(() => {
    void submit('useful', '');
  }, [submit]);

  const onSelectNeedsMore = useCallback(() => {
    setPendingSignal('needs-more');
  }, []);

  const onSelectOutdated = useCallback(() => {
    setPendingSignal('outdated');
  }, []);

  const onSubmitPending = useCallback(() => {
    if (!pendingSignal || pendingSignal === 'useful') return;
    void submit(pendingSignal, note);
  }, [note, pendingSignal, submit]);

  return {
    done,
    error,
    note,
    pendingSignal,
    busy,
    onSelectUseful,
    onSelectNeedsMore,
    onSelectOutdated,
    onNoteChange: setNote,
    onSubmitPending,
  };
}
