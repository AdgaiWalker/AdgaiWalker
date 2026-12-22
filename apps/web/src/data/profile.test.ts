import { describe, expect, it } from 'vitest';
import { getBrowseItems, getReadablePublicSlugs } from '../content';
import {
  collectReadablePublicSlugs,
  getHomeWorkSections,
  HOME_FEATURED_WORK_IDS,
  HOME_HIDDEN_WORK_IDS,
  HOME_MORE_WORK_IDS,
  HOME_STANDALONE_WORK_IDS,
  PROFILE,
  PROFILE_EN,
  resolveWorkEntry,
  selectHomeWorkSections,
  validateWorkCatalog,
  type WorkEntry,
  type WorkId,
} from './profile';

describe('profile SSOT', () => {
  it('aboutLink、work 与 projects 引用的每个 slug 都在公开文章库里（无死链）', () => {
    const slugs = new Set(getBrowseItems().map((item) => item.slug));
    expect(slugs.has(PROFILE.aboutLink.slug)).toBe(true);
    for (const entry of [...PROFILE.work, ...PROFILE.projects]) {
      if (entry.slug) expect(slugs.has(entry.slug)).toBe(true);
    }
  });

  it('首页作品区中英文共用同一顺位：默认 4 项核心作品 + 折叠 8 项，四类集合完备互斥，私有仓 dsh-mail 不挂外链', () => {
    const readableSlugs = getReadablePublicSlugs();
    const zh = getHomeWorkSections('zh-CN', { readableSlugs });
    const en = getHomeWorkSections('en', { readableSlugs });
    expect(zh.featured.map((item) => item.name)).toEqual([
      'Goodloop',
      'DoraZoom',
      'OwnLine',
      'Minimal UX',
    ]);
    expect(en.featured.map((item) => item.name)).toEqual([
      'Goodloop',
      'DoraZoom',
      'OwnLine',
      'Minimal UX',
    ]);
    expect(zh.more).toHaveLength(8);
    expect(en.more).toHaveLength(8);
    expect(zh.more.map((item) => item.id)).toEqual([...HOME_MORE_WORK_IDS]);
    expect(HOME_STANDALONE_WORK_IDS).toEqual(['cuspnow']);
    expect(HOME_HIDDEN_WORK_IDS).toEqual([]);
    expect(
      HOME_FEATURED_WORK_IDS.length
        + HOME_MORE_WORK_IDS.length
        + HOME_STANDALONE_WORK_IDS.length
        + HOME_HIDDEN_WORK_IDS.length,
    ).toBe(PROFILE.work.length + PROFILE.projects.length);
    const dshMailZh = zh.more.find((item) => item.id === 'dsh-mail');
    const dshMailEn = en.more.find((item) => item.id === 'dsh-mail');
    expect(dshMailZh).toBeDefined();
    expect(dshMailZh?.isPrivate).toBe(true);
    expect(dshMailEn?.isPrivate).toBe(true);
    expect(dshMailZh?.link).toBeUndefined();
    expect(dshMailEn?.link).toBeUndefined();
  });

  it('A05 撤回保护：dorazoom 不在公开可读集合时剥离 slug 并降级为外链；无外链则不渲染死链', () => {
    const withoutDorazoom = new Set(
      [...getReadablePublicSlugs()].filter((slug) => slug !== 'dorazoom'),
    );
    const zh = getHomeWorkSections('zh-CN', { readableSlugs: withoutDorazoom });
    const en = getHomeWorkSections('en', { readableSlugs: withoutDorazoom });
    const dzZh = zh.featured.find((item) => item.id === 'dorazoom');
    const dzEn = en.featured.find((item) => item.id === 'dorazoom');
    expect(dzZh?.slug).toBeUndefined();
    expect(dzZh?.link).toBe('https://dorazoom.goodloop.si/');
    expect(dzEn?.slug).toBeUndefined();
    expect(dzEn?.link).toBe('https://dorazoom.goodloop.si/');

    const slugOnlyWithdrawn = resolveWorkEntry(
      { id: 'dorazoom', name: 'DoraZoom', slug: 'dorazoom', story: 'only internal' },
      { readableSlugs: withoutDorazoom },
    );
    expect(slugOnlyWithdrawn.slug).toBeUndefined();
    expect(slugOnlyWithdrawn.link).toBeUndefined();

    const filtered = collectReadablePublicSlugs([
      { slug: 'ok', visibility: 'public', published: true, aiUsePolicy: { readable: true } },
      { slug: 'unreadable', visibility: 'public', published: true, aiUsePolicy: { readable: false } },
      { slug: 'missing-policy', visibility: 'public', published: true },
      { slug: 'missing-visibility', published: true, aiUsePolicy: { readable: true } },
      { slug: 'private-doc', visibility: 'private', published: true, aiUsePolicy: { readable: true } },
      { slug: 'draft-doc', visibility: 'draft', published: true, aiUsePolicy: { readable: true } },
      { slug: 'unpublished-doc', visibility: 'public', published: false, aiUsePolicy: { readable: true } },
    ]);
    expect([...filtered]).toEqual(['ok']);
  });

  it('现行中英文 PROFILE 通过作品目录校验（含 allowedSlugs）', () => {
    const allowedSlugs = new Set(getBrowseItems().map((item) => item.slug));
    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        allowedSlugs,
      }),
    ).not.toThrow();
    expect(() =>
      validateWorkCatalog({
        work: PROFILE_EN.work,
        projects: PROFILE_EN.projects,
        allowedSlugs,
      }),
    ).not.toThrow();
  });

  it('改域名、末尾斜杠或年份不影响首页作品顺位', () => {
    const mutatedWork: WorkEntry[] = PROFILE.work.map((entry) => ({
      ...entry,
      years: '2099',
      link: entry.link ? `${entry.link.replace(/\/$/, '')}/renamed/` : undefined,
    }));
    const mutatedProjects: WorkEntry[] = PROFILE.projects.map((entry) => ({
      ...entry,
      years: '2099',
      link: entry.link ? `${entry.link.replace(/\/$/, '')}/mirror/` : undefined,
    }));
    const result = selectHomeWorkSections(mutatedWork, mutatedProjects);
    expect(result.featured.map((item) => item.id)).toEqual([...HOME_FEATURED_WORK_IDS]);
    expect(result.more.map((item) => item.id)).toEqual([...HOME_MORE_WORK_IDS]);
  });

  it('负例 0：把 goodloop 从 featured 移除且未放入 more/standalone/hidden 时必须报错（不再静默消失）', () => {
    const featuredWithoutGoodloop = HOME_FEATURED_WORK_IDS.filter((id) => id !== 'goodloop');
    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        featuredIds: featuredWithoutGoodloop,
      }),
    ).toThrow(/Unassigned work entry id\(s\): goodloop/i);
    expect(() =>
      selectHomeWorkSections(PROFILE.work, PROFILE.projects, featuredWithoutGoodloop),
    ).toThrow(/Unassigned work entry id\(s\): goodloop/i);

    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        featuredIds: HOME_FEATURED_WORK_IDS,
        moreWorkIds: [...HOME_MORE_WORK_IDS, 'goodloop'],
      }),
    ).toThrow(/cannot appear in both featured and more/i);

    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        moreWorkIds: [...HOME_MORE_WORK_IDS, 'cuspnow'],
      }),
    ).toThrow(/cannot appear in both more and standalone/i);
  });

  it('负例 1：重复 ID 报错', () => {
    const duplicatedProjects: WorkEntry[] = [
      ...PROFILE.projects,
      { ...PROFILE.projects[0]!, name: 'Duplicate DoraZoom' },
    ];
    expect(() =>
      validateWorkCatalog({ work: PROFILE.work, projects: duplicatedProjects }),
    ).toThrow(/Duplicate work entry id/i);
  });

  it('负例 2：漏项或引用不存在 ID 报错', () => {
    const withoutOwnline = PROFILE.projects.filter((entry) => entry.id !== 'ownline');
    expect(() =>
      validateWorkCatalog({ work: PROFILE.work, projects: withoutOwnline }),
    ).toThrow(/Missing featured work id: ownline/);

    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        featuredIds: ['goodloop', 'nonexistent' as WorkId],
      }),
    ).toThrow(/Missing featured work id: nonexistent/);

    const withoutXyzidea = PROFILE.work.filter((entry) => entry.id !== 'xyzidea');
    expect(() =>
      validateWorkCatalog({ work: withoutXyzidea, projects: PROFILE.projects }),
    ).toThrow(/Missing folded work id: xyzidea/);
  });

  it('负例 3：slug 命中撤回/不可读集合时报错', () => {
    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        withdrawnSlugs: new Set(['dorazoom']),
      }),
    ).toThrow(/withdrawn\/unreadable slug "dorazoom"/i);

    const allowedWithoutDorazoom = new Set(
      getBrowseItems()
        .map((item) => item.slug)
        .filter((slug) => slug !== 'dorazoom'),
    );
    expect(() =>
      validateWorkCatalog({
        work: PROFILE.work,
        projects: PROFILE.projects,
        allowedSlugs: allowedWithoutDorazoom,
      }),
    ).toThrow(/unknown or non-public slug "dorazoom"/i);
  });

  it('负例 4：私有目标（isPrivate: true）误挂 link 或 slug 报错', () => {
    const leakedLink = PROFILE.projects.map((entry) =>
      entry.id === 'dsh-mail'
        ? { ...entry, link: 'https://github.com/AdgaiWalker/dsh-mail' }
        : entry,
    );
    expect(() =>
      validateWorkCatalog({ work: PROFILE.work, projects: leakedLink }),
    ).toThrow(/Private work entry "dsh-mail" must not expose link or slug/i);

    const leakedSlug = PROFILE.projects.map((entry) =>
      entry.id === 'dsh-mail' ? { ...entry, slug: 'dsh-mail' } : entry,
    );
    expect(() =>
      validateWorkCatalog({ work: PROFILE.work, projects: leakedSlug }),
    ).toThrow(/Private work entry "dsh-mail" must not expose link or slug/i);
  });
});
