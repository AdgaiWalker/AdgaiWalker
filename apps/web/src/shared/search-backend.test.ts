import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanPagefindTitle,
  normalizePagefindUrl,
  resetSearchBackendForTest,
  resolveSearchBackend,
} from './search-backend';

describe('search-backend (Pagefind 适配与本地回退)', () => {
  afterEach(() => {
    resetSearchBackendForTest();
  });

  it('规范化 Pagefind URL、清理站点后缀标题，并过滤历史快照路径', async () => {
    expect(normalizePagefindUrl('/posts/419a2f/index.html')).toBe('/posts/419a2f');
    expect(normalizePagefindUrl('index.html')).toBe('/');
    expect(cleanPagefindTitle('把害怕开始变成可执行动作 · Walker', '/posts/419a2f')).toBe(
      '把害怕开始变成可执行动作',
    );

    const backend = await resolveSearchBackend({
      search: async () => ({
        results: [
          { data: async () => ({ url: '/posts/419a2f/history/index.html', meta: { title: '历史 · 419a2f · Walker' } }) },
          { data: async () => ({ url: '/posts/419a2f/v/1/index.html', meta: { title: '419a2f v1 · Walker' } }) },
          { data: async () => ({ url: '/404.html', meta: { title: '页面未找到 · Walker' } }) },
          { data: async () => ({ url: '/posts/419a2f/index.html', meta: { title: '把害怕开始变成可执行动作 · Walker' } }) },
          { data: async () => ({ url: '/posts/419a2f/', meta: { title: '重复路径 · Walker' } }) },
          { data: async () => ({ url: '/posts/duplicate-title/index.html', meta: { title: '把害怕开始变成可执行动作 · Walker' } }) },
        ],
      }),
    });
    const hits = await backend.search('动作', 10);
    expect(hits).toEqual([{ url: '/posts/419a2f', title: '把害怕开始变成可执行动作' }]);
  });

  it('无 Pagefind 时无声回退到本地全文搜索', async () => {
    const backend = await resolveSearchBackend(null);
    const hits = await backend.search('烧烤架散热', 5);
    expect(hits.some((h) => h.url === '/posts/dora-gear')).toBe(true);
  });
});
