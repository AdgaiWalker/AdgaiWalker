/**
 * 搜索后端抽象 —— 生产直连 /pagefind/pagefind.js，开发态或无索引时无声回退本地正文匹配。
 */
import { searchContentItems, type SearchHit } from './search-content';

export type SearchBackend = {
  search(query: string, limit?: number): Promise<SearchHit[]>;
};

export type PagefindApi = {
  search: (
    query: string,
  ) => Promise<{ results: Array<{ data: () => Promise<{ url: string; meta?: { title?: string } }> }> }>;
};

const EXCLUDED_PATH_RE = /\/history$|\/v\/\d+$|^\/404(?:\.html)?$/;
let pagefindLoad: Promise<PagefindApi | null> | null = null;
let cachedHydratedBrowse: import('../content').ContentItem[] | null = null;

export function normalizePagefindUrl(rawUrl: string): string {
  const withLeading = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`;
  return withLeading.replace(/\/index\.html$/, '').replace(/\/$/, '') || '/';
}

export function cleanPagefindTitle(rawTitle: string | undefined, url: string): string {
  const cleaned = (rawTitle ?? url).replace(/\s*·\s*Walker.*$/, '').trim();
  return cleaned || url;
}

async function tryLoadPagefind(): Promise<PagefindApi | null> {
  if (typeof window === 'undefined') return null;
  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) return null;
  const w = window as unknown as { pagefind?: PagefindApi };
  if (w.pagefind) return w.pagefind;
  try {
    const mod = await import(/* @vite-ignore */ `${window.location.origin}/pagefind/pagefind.js`);
    const api = (mod as { default?: PagefindApi }).default ?? (mod as PagefindApi);
    if (api && typeof api.search === 'function') {
      w.pagefind = api;
      return api;
    }
  } catch {
    /* 索引未构建时无声回退 */
  }
  return null;
}

function localBackend(): SearchBackend {
  return {
    async search(query: string, limit = 10) {
      if (!cachedHydratedBrowse) {
        const [{ getBrowseItems }, { getAllPostBodies }] = await Promise.all([
          import('../content'),
          import('../content-bodies'),
        ]);
        const bodies = getAllPostBodies();
        cachedHydratedBrowse = getBrowseItems().map((item) =>
          item.body ? item : { ...item, body: bodies[item.slug] ?? '' },
        );
      }
      return searchContentItems(cachedHydratedBrowse, query, limit, 'full');
    },
  };
}

export function createPagefindBackend(api: PagefindApi): SearchBackend {
  return {
    async search(query: string, limit = 10) {
      const res = await api.search(query);
      const hits: SearchHit[] = [];
      const seen = new Set<string>();
      const seenTitles = new Set<string>();
      for (const r of res.results) {
        if (hits.length >= limit) break;
        const data = await r.data();
        const url = normalizePagefindUrl(data.url);
        const title = cleanPagefindTitle(data.meta?.title, url);
        const titleKey = title.trim().toLowerCase();
        if (EXCLUDED_PATH_RE.test(url) || seen.has(url) || seenTitles.has(titleKey)) continue;
        seen.add(url);
        seenTitles.add(titleKey);
        hits.push({ url, title });
      }
      return hits;
    },
  };
}

export async function resolveSearchBackend(overridePagefind?: PagefindApi | null): Promise<SearchBackend> {
  if (overridePagefind) return createPagefindBackend(overridePagefind);
  if (overridePagefind === null) return localBackend();
  if (!pagefindLoad) pagefindLoad = tryLoadPagefind();
  const api = await pagefindLoad;
  return api ? createPagefindBackend(api) : localBackend();
}

export function resetSearchBackendForTest(): void {
  pagefindLoad = null;
  cachedHydratedBrowse = null;
}
