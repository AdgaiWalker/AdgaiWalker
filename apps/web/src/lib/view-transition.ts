/**
 * view-transition — 原生同文档标题共享锚点过渡，含唯一命名清理、降级与无障碍焦点移交。
 */
import type { MouseEvent as ReactMouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { NavigateFunction, NavigateOptions, To } from 'react-router-dom';

type DocumentWithVT = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<void> };
};

const VT_NAME = 'walker-active-title';

function focusMainHeading(): void {
  const heading = document.querySelector<HTMLElement>('main h1');
  if (!heading) return;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: true });
}

function clearTransitionNames(): void {
  if (typeof document === 'undefined') return;
  for (const el of document.querySelectorAll<HTMLElement>(`[style*="${VT_NAME}"]`)) {
    el.style.viewTransitionName = '';
  }
}

export function navigateWithViewTransition(
  navigate: NavigateFunction,
  to: To,
  options?: NavigateOptions & { sourceElement?: HTMLElement | null },
): void {
  const { sourceElement, ...navOptions } = options ?? {};
  const doc = typeof document !== 'undefined' ? (document as DocumentWithVT) : undefined;
  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

  clearTransitionNames();

  if (!doc?.startViewTransition || reduced) {
    navigate(to, navOptions);
    window.setTimeout(focusMainHeading, 0);
    return;
  }

  if (sourceElement) {
    sourceElement.style.viewTransitionName = VT_NAME;
  }

  const transition = doc.startViewTransition(() => {
    flushSync(() => {
      navigate(to, navOptions);
    });
  });

  void transition.finished.finally(() => {
    clearTransitionNames();
    focusMainHeading();
  });
}

export function handleTransitionLinkClick(
  event: ReactMouseEvent<HTMLAnchorElement>,
  navigate: NavigateFunction,
  to: To,
  options?: NavigateOptions & { sourceElement?: HTMLElement | null },
): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  navigateWithViewTransition(navigate, to, options);
}
