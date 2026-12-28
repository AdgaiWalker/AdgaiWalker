/**
 * 剪贴板复制反馈 Hook：防快速连点 timer 竞态，卸载时自动清理定时器。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { trackJourneyAct } from '../shared/journey-probe';

export function useCopyFeedback(resetMs = 1800) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    },
    [],
  );

  const copy = useCallback(
    async (
      text: string,
      key = 'default',
      onError?: (error: unknown) => void,
    ): Promise<boolean> => {
      setCopyFailed(false);
      try {
        await navigator.clipboard.writeText(text);
        trackJourneyAct('copy', key !== 'default' ? { label: key } : {});
        setCopiedKey(key);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => setCopiedKey(null), resetMs);
        return true;
      } catch (error) {
        setCopyFailed(true);
        onError?.(error);
        return false;
      }
    },
    [resetMs],
  );

  return {
    copiedKey,
    isCopied: (key = 'default') => copiedKey === key,
    copyFailed,
    copy,
  };
}
