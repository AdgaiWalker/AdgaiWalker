/**
 * useContentSearch — IME 组词守卫 + 防抖查询（优先 Pagefind）+ 漏搜静默上报。
 */
import { useEffect, useState } from 'react';
import { publicApi } from '../api/public-api';
import { resolveSearchBackend } from '../shared/search-backend';
import type { SearchHit } from '../shared/search-content';

const DEBOUNCE_MS = 220;
const PINYIN_FRAGMENT_RE = /^[a-z]+'[a-z']+$/i;

export function shouldRecordSearchMiss(query: string): boolean {
  const trimmed = query.trim();
  if (trimmed.length < 2) return false;
  return !PINYIN_FRAGMENT_RE.test(trimmed);
}

export function useContentSearch(open: boolean, composing = false) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setHits([]);
      setSearched(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || composing) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setSearched(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const backend = await resolveSearchBackend();
        const next = await backend.search(trimmed, 10);
        if (cancelled) return;
        setHits(next);
        setSearched(true);
        if (!next.length && shouldRecordSearchMiss(trimmed)) {
          void publicApi.searchMiss(trimmed).catch(() => {});
        }
      })();
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, composing]);

  return { query, hits, searched, onQueryChange: setQuery };
}
