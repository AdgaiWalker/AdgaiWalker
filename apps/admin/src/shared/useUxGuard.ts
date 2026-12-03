import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject, type UIEvent } from "react";

export const WEBKIT_IME_GUARD_MS = 500;
export const PIN_TOLERANCE_PX = 40;
export const USER_SCROLL_COOLDOWN_MS = 150;

/**
 * Guards Enter key handlers against WebKit's premature `compositionend` before keydown.
 */
export function useImeEnterGuard() {
  const composingRef = useRef(false);
  const lastCompositionEndRef = useRef(-Infinity);

  const onCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const onCompositionEnd = useCallback(() => {
    composingRef.current = false;
    lastCompositionEndRef.current = performance.now();
  }, []);

  const isImeEnter = useCallback((e: KeyboardEvent) => {
    const native = e.nativeEvent as globalThis.KeyboardEvent | undefined;
    return (
      composingRef.current ||
      Boolean(native?.isComposing) ||
      native?.keyCode === 229 ||
      e.keyCode === 229 ||
      performance.now() - lastCompositionEndRef.current < WEBKIT_IME_GUARD_MS
    );
  }, []);

  return {
    compositionProps: {
      onCompositionStart,
      onCompositionEnd,
    },
    isImeEnter,
  };
}

/**
 * Pins a scrollable container to the bottom when within 40px, yielding immediately to user scrolls.
 */
export function useAutoScrollPin<T extends HTMLElement>(ref: RefObject<T | null>, trigger: unknown) {
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  const lastUserScrollAtRef = useRef(-Infinity);
  const programmaticRef = useRef(false);
  const expectedScrollTopRef = useRef(0);

  const scrollElementToBottom = useCallback((el: T) => {
    programmaticRef.current = true;
    el.scrollTop = el.scrollHeight;
    expectedScrollTopRef.current = el.scrollTop;
    const clear = () => {
      programmaticRef.current = false;
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(clear);
    } else {
      queueMicrotask(clear);
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    pinnedRef.current = true;
    setPinned(true);
    if (ref.current) {
      scrollElementToBottom(ref.current);
    }
  }, [ref, scrollElementToBottom]);

  const onScroll = useCallback(
    (e?: UIEvent<T>) => {
      const el = e?.currentTarget ?? ref.current;
      if (!el) return;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= PIN_TOLERANCE_PX;
      if (programmaticRef.current && Math.abs(el.scrollTop - expectedScrollTopRef.current) <= PIN_TOLERANCE_PX) {
        programmaticRef.current = false;
        pinnedRef.current = true;
        setPinned(true);
        return;
      }
      programmaticRef.current = false;
      lastUserScrollAtRef.current = performance.now();
      pinnedRef.current = atBottom;
      setPinned(atBottom);
    },
    [ref],
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !pinnedRef.current) return;
    if (performance.now() - lastUserScrollAtRef.current < USER_SCROLL_COOLDOWN_MS) return;
    scrollElementToBottom(el);
  }, [ref, trigger, scrollElementToBottom]);

  return { pinned, scrollToBottom, onScroll };
}
