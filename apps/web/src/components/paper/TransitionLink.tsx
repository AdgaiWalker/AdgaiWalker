/**
 * TransitionLink — 带 View Transition 与来源上下文（fromBrowse + 点击瞬间 scrollY）的路由链接。
 */
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { handleTransitionLinkClick } from '../../lib/view-transition';
import type { BrowseLocationState, BrowseReturnTarget } from '../../shared/browse-return';

function buildBrowseState(fromBrowse?: BrowseReturnTarget): BrowseLocationState | undefined {
  if (!fromBrowse) return undefined;
  return {
    fromBrowse: {
      ...fromBrowse,
      scrollY: typeof window !== 'undefined' ? window.scrollY : 0,
    },
  };
}

export function TransitionLink({
  to,
  className,
  fromBrowse,
  titleSelector,
  children,
}: {
  to: string;
  className?: string;
  fromBrowse?: BrowseReturnTarget;
  titleSelector?: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();

  return (
    <Link
      to={to}
      state={buildBrowseState(fromBrowse)}
      className={className}
      onClick={(event) => {
        const sourceElement = titleSelector
          ? event.currentTarget.querySelector<HTMLElement>(titleSelector)
          : null;
        handleTransitionLinkClick(event, navigate, to, {
          state: buildBrowseState(fromBrowse),
          sourceElement,
        });
      }}
    >
      {children}
    </Link>
  );
}
