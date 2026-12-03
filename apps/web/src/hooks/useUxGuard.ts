/**
 * useUxGuard — 极简体验物理护栏：
 * 1. WebKit/Safari IME 500ms 防误发窗口（useImeEnterGuard）
 * 2. 聊天流贴底吸附 + 用户上滑 40px 脱锁 + 150ms 冷却（useAutoScrollPin）
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';

export const WEBKIT_IME_GUARD_MS = 500;
export const PIN_TOLERANCE_PX = 40;
export const USER_SCROLL_COOLDOWN_MS = 150;

export type ImeEnterGuardOptions<T extends HTMLElement = HTMLElement> = {
  onCompositionStart?: (event: CompositionEvent<T>) => void;
  onCompositionEnd?: (event: CompositionEvent<T>) => void;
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
    if (
      composingRef.current ||
      event.nativeEvent?.isComposing ||
      event.nativeEvent?.keyCode === 229
    ) {
      return true;
    }
    if (
      lastCompositionEndRef.current !== null &&
      performance.now() - lastCompositionEndRef.current < WEBKIT_IME_GUARD_MS
    ) {
      return true;
    }
    return false;
  }, []);

  return { composing, compositionProps, isImeEnter };
}

export function useAutoScrollPin<T extends HTMLElement>(
  ref: RefObject<T | null>,
  trigger: unknown,
) {
  const pinnedRef = useRef(true);
  const programmaticRef = useRef(false);
  const lastUserScrollAtRef = useRef<number | null>(null);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (programmaticRef.current) {
      programmaticRef.current = false;
      if (distanceToBottom <= PIN_TOLERANCE_PX) return;
    }
    lastUserScrollAtRef.current = performance.now();
    pinnedRef.current = distanceToBottom <= PIN_TOLERANCE_PX;
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !pinnedRef.current) return;
    if (
      lastUserScrollAtRef.current !== null &&
      performance.now() - lastUserScrollAtRef.current < USER_SCROLL_COOLDOWN_MS
    ) {
      return;
    }
    programmaticRef.current = true;
    try {
      el.scrollTop = el.scrollHeight;
    } catch {
      // jsdom 等环境只读 scrollTop 时回退到 scrollTo
    }
    el.scrollTo?.({ top: el.scrollHeight });

    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(() => {
        programmaticRef.current = false;
      });
      return () => {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(raf);
        }
        programmaticRef.current = false;
      };
    }
    programmaticRef.current = false;
  }, [ref, trigger]);

  return { onScroll };
}
