/**
 * TOC 高亮 — 根据标题 DOM 位置与锚点点击/hash 变化同步 active id。
 * 依赖：resolveActiveTocId；调用方传入 toc id 列表。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveActiveTocId } from '../shared/article-outline';

export function useTocActive(ids: readonly string[]): {
  activeId: string | null;
  selectTocId: (id: string) => void;
} {
  const [activeId, setActiveId] = useState<string | null>(ids[0] ?? null);
  const pinnedUntilRef = useRef<number>(0);

  const selectTocId = useCallback(
    (id: string) => {
      if (!ids.includes(id)) return;
      pinnedUntilRef.current = Date.now() + 700;
      setActiveId(id);
    },
    [ids],
  );

  useEffect(() => {
    if (ids.length === 0 || typeof window === 'undefined') {
      setActiveId(null);
      return;
    }

    const syncFromHash = (): boolean => {
      const hashId = window.location.hash.replace(/^#/, '');
      if (!hashId) return false;
      let decoded = hashId;
      try {
        decoded = decodeURIComponent(hashId);
      } catch {
        /* keep raw */
      }
      if (!ids.includes(decoded)) return false;
      pinnedUntilRef.current = Date.now() + 700;
      setActiveId(decoded);
      return true;
    };

    const update = () => {
      if (Date.now() < pinnedUntilRef.current) return;
      const tops = ids.map((id) => {
        const node = document.getElementById(id);
        if (!node) return Number.POSITIVE_INFINITY;
        return node.getBoundingClientRect().top + window.scrollY;
      });
      setActiveId(resolveActiveTocId(window.scrollY, tops, ids));
    };

    if (!syncFromHash()) {
      pinnedUntilRef.current = 0;
      update();
    }

    const onHashChange = () => {
      syncFromHash();
    };

    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [ids]);

  return { activeId, selectTocId };
}
