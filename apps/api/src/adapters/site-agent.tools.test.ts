import { describe, expect, it } from 'vitest';
import type { PublicSnapshotItem } from '@walker/shared/ops';
import type { FsPublicSnapshotRepository } from './fs-public-snapshot.repository';
import type { SiteContentFullEntry } from './fs-site-content-index';
import { createSiteAgentToolExecutor } from './site-agent.tools';

const ENTRIES: SiteContentFullEntry[] = [
  {
    slug: 'dora-gear',
    title: '我的生产力装备',
    summary: '京东 280 元便携屏与 MacBook 实测',
    tags: ['gear', 'mac'],
    actionable: true,
    body: '主力便携屏是京东买的 280 元 18W 屏，M1 Pro 30W 直连可点亮。推荐搭配 [[used-macbook-guide]]。',
  },
  {
    slug: 'used-macbook-guide',
    title: '二手 MacBook 选购指南',
    summary: '2800 元买 M1 Pro',
    tags: ['mac'],
    actionable: true,
    body: '验机要点和续航检查清单。',
  },
];

const CITABLE_TITLES = new Map(ENTRIES.map((e) => [e.slug, e.title]));

function makeSnapshotRepo(items: PublicSnapshotItem[], denied: string[] = []): FsPublicSnapshotRepository {
  return {
    async readActive() {
      return {
        buildId: 'test',
        collectionHash: 'a'.repeat(64),
        items: items.map((item) => ({ ...item, hash: 'h' })),
      };
    },
    async readDeniedSlugs() {
      return new Set(denied);
    },
  } as unknown as FsPublicSnapshotRepository;
}

describe('site-agent tools (fail-closed)', () => {
  it('get_profile returns 他 / 男 and hides private dsh-mail links', async () => {
    const exec = createSiteAgentToolExecutor({ entries: ENTRIES, citableTitles: CITABLE_TITLES });
    const res = await exec('get_profile', {});
    const profile = res.result as {
      pronoun: string;
      gender: string;
      projects: Array<{ id: string; isPrivate?: boolean; link?: string; slug?: string }>;
    };
    expect(profile.pronoun).toBe('他');
    expect(profile.gender).toBe('男');
    const mail = profile.projects.find((p) => p.id === 'dsh-mail');
    expect(mail?.isPrivate).toBe(true);
    expect(mail?.link).toBeUndefined();
    expect(mail?.slug).toBeUndefined();
  });

  it('search_site & read_article read only citable entries and reject unknown slugs', async () => {
    const exec = createSiteAgentToolExecutor({ entries: ENTRIES, citableTitles: CITABLE_TITLES });
    const search = await exec('search_site', { query: '便携屏', limit: 3 });
    const hits = (search.result as { hits: Array<{ slug: string }> }).hits;
    expect(hits.map((h) => h.slug)).toEqual(['dora-gear']);

    const okRead = await exec('read_article', { slug: 'dora-gear' });
    expect(okRead.isError).toBeUndefined();
    expect((okRead.result as { body: string }).body).toContain('280 元');

    const badRead = await exec('read_article', { slug: 'private-draft' });
    expect(badRead.isError).toBe(true);
  });

  it('get_graph_neighbors uses body links only, blocks denied/unreadable targets, and omits summary for non-citable neighbors', async () => {
    const snapshotItems: PublicSnapshotItem[] = [
      {
        slug: 'dora-gear',
        title: '我的生产力装备',
        updated: '2026-12-01',
        summary: 'gear summary',
        tags: ['gear'],
        type: 'post',
        body: '参考 [[used-macbook-guide]] 和 [[non-citable-note]] 以及 [[denied-note]] 和 [[hidden-note]]',
        readable: true,
        citable: true,
        // 即使 frontmatter.related / series 指向无关文章也绝不能建边
        related: ['unrelated-series-note'],
        series: 'hardware',
      } as unknown as PublicSnapshotItem,
      {
        slug: 'used-macbook-guide',
        title: '二手 MacBook 选购指南',
        updated: '2026-11-01',
        summary: 'mac summary',
        tags: ['mac'],
        type: 'post',
        body: '外接屏可以看 [装备](/posts/dora-gear)。',
        readable: true,
        citable: true,
      },
      {
        slug: 'non-citable-note',
        title: '仅可读不可引用笔记',
        updated: '2026-10-01',
        summary: 'SECRET SUMMARY SHOULD NOT LEAK',
        tags: [],
        type: 'post',
        body: '正文',
        readable: true,
        citable: false,
      },
      {
        slug: 'denied-note',
        title: '被 deny 封禁',
        updated: '2026-10-01',
        summary: 'deny',
        tags: [],
        type: 'post',
        body: '[[dora-gear]]',
        readable: true,
        citable: true,
      },
      {
        slug: 'hidden-note',
        title: '不可读草稿',
        updated: '2026-10-01',
        summary: 'hidden',
        tags: [],
        type: 'post',
        body: '[[dora-gear]]',
        readable: false,
        citable: false,
      },
      {
        slug: 'unrelated-series-note',
        title: '同系列但无正文链接',
        updated: '2026-09-01',
        summary: 'series',
        tags: [],
        type: 'post',
        body: '完全没链接到 dora-gear。',
        readable: true,
        citable: true,
        series: 'hardware',
      } as unknown as PublicSnapshotItem,
    ];

    const exec = createSiteAgentToolExecutor({
      entries: ENTRIES,
      citableTitles: CITABLE_TITLES,
      snapshotRepo: makeSnapshotRepo(snapshotItems, ['denied-note']),
    });

    const graphRes = await exec('get_graph_neighbors', { slug: 'dora-gear' });
    const data = graphRes.result as {
      outgoing: Array<{ slug: string; summary?: string; citable: boolean }>;
      incoming: Array<{ slug: string; summary?: string; citable: boolean }>;
    };
    expect(data.outgoing.map((n) => n.slug)).toEqual(['used-macbook-guide', 'non-citable-note']);
    expect(data.outgoing[0]?.summary).toBe('mac summary');
    expect(data.outgoing[1]?.citable).toBe(false);
    expect('summary' in data.outgoing[1]!).toBe(false);
    expect(data.incoming.map((n) => n.slug)).toEqual(['used-macbook-guide']);

    const deniedSource = await exec('get_graph_neighbors', { slug: 'denied-note' });
    expect(deniedSource.isError).toBe(true);
  });

  it('search_site 与 read_article 透出 updated 日期，同等相关度时近期文章靠前', async () => {
    const datedEntries: SiteContentFullEntry[] = [
      {
        slug: 'old-idea',
        title: '工具点子笔记',
        updated: '2026-05-01',
        summary: '早期想法记录',
        tags: ['idea'],
        actionable: true,
        body: '一些早期关于工具的想法。',
      },
      {
        slug: 'new-idea',
        title: '工具点子实践',
        updated: '2026-12-26',
        summary: '最新想法记录',
        tags: ['idea'],
        actionable: true,
        body: '近期关于工具的实操想法。',
      },
    ];
    const exec = createSiteAgentToolExecutor({
      entries: datedEntries,
      citableTitles: new Map(datedEntries.map((e) => [e.slug, e.title])),
    });

    const search = await exec('search_site', { query: '工具', limit: 5 });
    const hits = (search.result as { hits: Array<{ slug: string; updated: string }> }).hits;
    expect(hits.map((h) => h.slug)).toEqual(['new-idea', 'old-idea']);
    expect(hits[0]?.updated).toBe('2026-12-26');
    expect(hits[1]?.updated).toBe('2026-05-01');

    const article = await exec('read_article', { slug: 'new-idea' });
    expect((article.result as { updated: string }).updated).toBe('2026-12-26');
  });
});
