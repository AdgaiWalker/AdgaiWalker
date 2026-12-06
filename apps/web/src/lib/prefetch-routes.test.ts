import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefetchProps, prefetchRoute, registerRoutePreloaders } from './prefetch-routes';

describe('prefetchRoutes', () => {
  const originalConnection = (navigator as Navigator & { connection?: unknown }).connection;

  afterEach(() => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: originalConnection,
    });
    vi.restoreAllMocks();
  });

  it('dedups preloaders per route key on hover/focus and skips history/version subroutes', () => {
    const postsLoader = vi.fn().mockResolvedValue({});
    const detailLoader = vi.fn().mockResolvedValue({});
    const graphLoader = vi.fn().mockResolvedValue({});
    registerRoutePreloaders({
      posts: postsLoader,
      'post-detail': detailLoader,
      graph: graphLoader,
    });

    const postsHandlers = prefetchProps('/posts?c=make');
    postsHandlers.onMouseEnter();
    postsHandlers.onFocus();
    expect(postsLoader).toHaveBeenCalledTimes(1);

    prefetchRoute('/posts/alpha/history');
    prefetchRoute('/posts/alpha/v/1');
    expect(detailLoader).not.toHaveBeenCalled();

    prefetchRoute('/posts/alpha');
    prefetchRoute('/posts/beta');
    expect(detailLoader).toHaveBeenCalledTimes(1);

    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    });
    prefetchRoute('/graph');
    expect(graphLoader).not.toHaveBeenCalled();
  });
});
