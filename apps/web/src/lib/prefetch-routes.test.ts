import { afterEach, describe, expect, it, vi } from 'vitest';
import * as articleVersions from '../article-versions';
import * as postShards from '../post-shards';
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
    const postShardSpy = vi.spyOn(postShards, 'prefetchPostShard').mockImplementation(() => {});
    const versionShardSpy = vi
      .spyOn(articleVersions, 'prefetchArticleVersionsShard')
      .mockImplementation(() => {});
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
    expect(versionShardSpy).toHaveBeenCalledWith('alpha');

    prefetchRoute('/posts/alpha');
    prefetchRoute('/posts/beta');
    expect(detailLoader).toHaveBeenCalledTimes(1);
    expect(postShardSpy).toHaveBeenCalledWith('alpha');
    expect(postShardSpy).toHaveBeenCalledWith('beta');

    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    });
    prefetchRoute('/graph');
    prefetchRoute('/posts/gamma');
    expect(graphLoader).not.toHaveBeenCalled();
    expect(postShardSpy).not.toHaveBeenCalledWith('gamma');
  });
});
