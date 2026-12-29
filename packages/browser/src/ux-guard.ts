/**
 * useUxGuard — 浏览器端极简体验物理护栏：
 * 1. WebKit/Safari IME 500ms 防误发窗口（useImeEnterGuard）
 * 2. 流式容器贴底吸附 + 用户上滑 40px 脱锁 + 150ms 冷却（useAutoScrollPin）
 */
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
  type RefObject,
  type UIEvent,
} from 'react';

export const WEBKIT_IME_GUARD_MS = 500;
export const PIN_TOLERANCE_PX = 40;
export const USER_SCROLL_COOLDOWN_MS = 150;

export type ImeEnterGuardOptions<T extends HTMLElement = HTMLElement> = {
  onCompositionStart?: (event: CompositionEvent<T>) => void;
  onCompositionEnd?: (event: CompositionEvent<T>) => void;
  guardMs?: number;
};

export function useImeEnterGuard<T extends HTMLElement = HTMLElement>(
  options?: ImeEnterGuardOptions<T>,
) {
  const composingRef = useRef(false);
  const lastCompositionEndRef = useRef<number | null>(null);
  const [composing, setComposing] = useState(false);

  const onStartRef = useRef(options?.onCompositionStart);
  onStartRef.current = options?.onCompositionStart;
  const onEndRef = useRef(options?.onCompositionEnd);
  onEndRef.current = options?.onCompositionEnd;
  const guardMsRef = useRef(options?.guardMs ?? WEBKIT_IME_GUARD_MS);
  guardMsRef.current = options?.guardMs ?? WEBKIT_IME_GUARD_MS;

  const onCompositionStart = useCallback((event: CompositionEvent<T>) => {
    composingRef.current = true;
    lastCompositionEndRef.current = null;
    setComposing(true);
    onStartRef.current?.(event);
  }, []);

  const onCompositionEnd = useCallback((event: CompositionEvent<T>) => {
    composingRef.current = false;
    lastCompositionEndRef.current = performance.now();
    setComposing(false);
    onEndRef.current?.(event);
  }, []);

  const compositionProps = useMemo(
    () => ({ onCompositionStart, onCompositionEnd }),
    [onCompositionStart, onCompositionEnd],
  );

  const isImeEnter = useCallback((event: KeyboardEvent<T>): boolean => {
    const native = event.nativeEvent as globalThis.KeyboardEvent | undefined;
    if (
      composingRef.current ||
      Boolean(native?.isComposing) ||
      native?.keyCode === 229 ||
      event.keyCode === 229
    ) {
      return true;
    }
    return (
      lastCompositionEndRef.current !== null &&
      performance.now() - lastCompositionEndRef.current < guardMsRef.current
    );
  }, []);

  return { composing, compositionProps, isImeEnter };
}

export function useAutoScrollPin<T extends HTMLElement>(
  ref: RefObject<T | null>,
  trigger: unknown,
) {
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  const programmaticRef = useRef(false);
  const lastUserScrollAtRef = useRef<number | null>(null);
  const expectedScrollTopRef = useRef(0);

  const scrollElementToBottom = useCallback((el: T): (() => void) | undefined => {
    programmaticRef.current = true;
    try {
      el.scrollTop = el.scrollHeight;
    } catch {
      // jsdom 等环境只读 scrollTop 时回退到 scrollTo
    }
    el.scrollTo?.({ top: el.scrollHeight });
    expectedScrollTopRef.current = el.scrollTop;

    const clear = () => {
      programmaticRef.current = false;
    };
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(clear);
      return () => {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(raf);
        }
        programmaticRef.current = false;
      };
    }
    queueMicrotask(clear);
    return () => {
      programmaticRef.current = false;
    };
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
      const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const atBottom = distanceToBottom <= PIN_TOLERANCE_PX;
      if (
        programmaticRef.current &&
        (atBottom || Math.abs(el.scrollTop - expectedScrollTopRef.current) <= PIN_TOLERANCE_PX)
      ) {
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
    if (
      lastUserScrollAtRef.current !== null &&
      performance.now() - lastUserScrollAtRef.current < USER_SCROLL_COOLDOWN_MS
    ) {
      return;
    }
    return scrollElementToBottom(el);
  }, [ref, trigger, scrollElementToBottom]);

  return { pinned, scrollToBottom, onScroll };
}
