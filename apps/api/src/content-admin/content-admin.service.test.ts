import 'reflect-metadata';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Test } from '@nestjs/testing';
import { verifyContentBundle } from '@walker/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { ContentSyncService } from '../content-sync/content-sync.service';
import type { ContentFileDetail, ContentFileRepositoryPort } from '../ports/content-file.repository';
import { CONTENT_FILE_REPOSITORY } from '../ports/content-file.repository';
import { CONTENT_MUTATION_SERVICE } from '../ports/content-mutation.port';
import { PRISMA } from '../ports/prisma.port';
import { ContentAdminService } from './content-admin.service';
import { patchSeriesFrontmatter } from './content-series.helper';

const execFileAsync = promisify(execFile);
async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

const { spawnMock, realSpawnRef } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  realSpawnRef: { current: null as ((...args: any[]) => any) | null },
}));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  realSpawnRef.current = actual.spawn as (...args: any[]) => any;
  spawnMock.mockImplementation((...args: any[]) => realSpawnRef.current!(...args));
  return { ...actual, spawn: spawnMock };
});

const raw = '---\ntitle: 人工保存\ntype: knowledge\n---\n正文';
const hash = 'a'.repeat(64);
const detail = { slug: 'manual-save', title: '人工保存', type: 'knowledge', updatedAt: '2026-09-25T00:00:00.000Z', raw, hash, ext: '.md' as const };

afterEach(() => {
  vi.unstubAllEnvs();
  spawnMock.mockReset();
  if (realSpawnRef.current) {
    spawnMock.mockImplementation((...args: any[]) => realSpawnRef.current!(...args));
  }
});

it('人工保存委托受控变更服务，不再启动 content:gen 刷新公共索引', async () => {
  vi.stubEnv('CONTENT_GEN_ON_SAVE', 'true');
  const files: ContentFileRepositoryPort = {
    async list() { return []; },
    async get() { return detail; },
    async save() { return detail; },
    async delete() { return true; },
  };
  const mutation = { saveManual: vi.fn(async () => detail) };
  const child = { unref: vi.fn(), on: vi.fn().mockReturnThis() };
  spawnMock.mockReturnValue(child);
  const module = await Test.createTestingModule({
    providers: [
      ContentAdminService,
      { provide: CONTENT_FILE_REPOSITORY, useValue: files },
      { provide: CONTENT_MUTATION_SERVICE, useValue: mutation },
    ],
  }).compile();
  try {
    await module.get(ContentAdminService).save('manual-save', raw, hash);
    expect(mutation.saveManual).toHaveBeenCalledWith(expect.objectContaining({
      slug: 'manual-save', raw, expectedHash: hash, actor: 'owner',
    }));
    expect(spawnMock).not.toHaveBeenCalled();
  } finally {
    await module.close();
  }
});

it('记录社媒宣发流水，并统计总分享次数与最近分享时间', async () => {
  const auditRecords: any[] = [];
  const mockPrisma = {
    getClient: vi.fn(() => ({
      auditRecord: {
        create: vi.fn(async ({ data }: any) => {
          auditRecords.push(data);
          return data;
        }),
        findMany: vi.fn(async ({ where }: any) => {
          if (where.targetId) {
            return auditRecords.filter(
              (r) => r.targetType === where.targetType && r.targetId === where.targetId && r.action === where.action,
            );
          }
          return auditRecords.filter((r) => r.targetType === where.targetType && r.action === where.action);
        }),
      },
    })),
  };

  const files: ContentFileRepositoryPort = {
    async list() { return []; },
    async get(slug: string) { return slug === 'test-article' ? detail : null; },
    async save() { return detail; },
    async delete() { return true; },
  };
  const mutation = { saveManual: vi.fn(async () => detail) };

  const module = await Test.createTestingModule({
    providers: [
      ContentAdminService,
      { provide: CONTENT_FILE_REPOSITORY, useValue: files },
      { provide: CONTENT_MUTATION_SERVICE, useValue: mutation },
      { provide: PRISMA, useValue: mockPrisma },
    ],
  }).compile();

  try {
    const service = module.get(ContentAdminService);

    // 初始状态：未分享
    const initStats = await service.getSocialStats('test-article');
    expect(initStats.shareCount).toBe(0);
    expect(initStats.lastSharedAt).toBeNull();

    // 第一次分享：overview 角度
    const res1 = await service.recordSocialShare('test-article', { channel: 'x', angle: 'overview' });
    expect(res1.ok).toBe(true);
    expect(res1.record.channel).toBe('x');
    expect(res1.record.angle).toBe('overview');
    expect(res1.stats.shareCount).toBe(1);

    // 第二次重复引用分享：quote 角度
    const res2 = await service.recordSocialShare('test-article', { channel: 'x', angle: 'quote', note: '二次金句引用' });
    expect(res2.stats.shareCount).toBe(2);
    expect(res2.record.note).toBe('二次金句引用');

    // 批量汇总
    const summary = await service.getAllSocialStatsSummary();
    expect(summary['test-article']?.shareCount).toBe(2);
    expect(summary['test-article']?.lastSharedAt).toBeDefined();
  } finally {
    await module.close();
  }
});

it('支持删除草稿文章并写入审计日志', async () => {
  const auditRecords: any[] = [];
  const mockPrisma = {
    getClient: vi.fn(() => ({
      auditRecord: {
        create: vi.fn(async ({ data }: any) => {
          auditRecords.push(data);
          return data;
        }),
      },
    })),
  };
  const files: ContentFileRepositoryPort = {
    async list() { return []; },
    async get(slug: string) { return slug === 'draft-to-delete' ? detail : null; },
    async save() { return detail; },
    delete: vi.fn(async () => true),
  };
  const mutation = { saveManual: vi.fn(async () => detail) };

  const module = await Test.createTestingModule({
    providers: [
      ContentAdminService,
      { provide: CONTENT_FILE_REPOSITORY, useValue: files },
      { provide: CONTENT_MUTATION_SERVICE, useValue: mutation },
      { provide: PRISMA, useValue: mockPrisma },
    ],
  }).compile();

  try {
    const service = module.get(ContentAdminService);
    const res = await service.deleteDoc('draft-to-delete');
    expect(res).toMatchObject({ ok: true, slug: 'draft-to-delete', scope: 'local-draft' });
    expect(files.delete).toHaveBeenCalledWith('draft-to-delete');
    expect(auditRecords).toHaveLength(1);
    expect(auditRecords[0].action).toBe('content.delete');
    expect(auditRecords[0].targetId).toBe('draft-to-delete');

    await expect(service.deleteDoc('not-exist')).rejects.toMatchObject({
      response: { code: 'content-not-found' },
    });
  } finally {
    await module.close();
  }
});

it('支持无损导出单篇与全站校验和内容包，并拦截篡改包、支持 dryRun 与 skip/overwrite 策略导入', async () => {
  const store = new Map<string, typeof detail>([
    ['alpha-post', { ...detail, slug: 'alpha-post', title: 'Alpha', raw: '---\ntitle: Alpha\ntype: wise\n---\n\nAlpha body\n' }],
  ]);
  const auditRecords: any[] = [];
  const mockPrisma = {
    getClient: vi.fn(() => ({
      auditRecord: {
        create: vi.fn(async ({ data }: any) => {
          auditRecords.push(data);
          return data;
        }),
      },
    })),
  };
  const files: ContentFileRepositoryPort = {
    async list() {
      return [...store.values()].map((d) => ({ slug: d.slug, title: d.title, type: d.type, updatedAt: d.updatedAt }));
    },
    async get(slug: string) { return store.get(slug) ?? null; },
    async save() { return detail; },
    async delete() { return true; },
  };
  const mutation = {
    saveManual: vi.fn(async ({ slug, raw }: { slug: string; raw: string }) => {
      const next = { ...detail, slug, raw, hash: createHash('sha256').update(raw, 'utf8').digest('hex') };
      store.set(slug, next);
      return next;
    }),
  };

  const module = await Test.createTestingModule({
    providers: [
      ContentAdminService,
      { provide: CONTENT_FILE_REPOSITORY, useValue: files },
      { provide: CONTENT_MUTATION_SERVICE, useValue: mutation },
      { provide: PRISMA, useValue: mockPrisma },
    ],
  }).compile();

  try {
    const service = module.get(ContentAdminService);

    // 1. 单篇导出
    const single = await service.exportContent('alpha-post');
    expect(single).toMatchObject({ slug: 'alpha-post', ext: '.md' });
    expect('raw' in single && single.raw).toContain('Alpha body');

    // 2. 全站内容包导出
    const bundle = await service.exportContent();
    expect(bundle).toMatchObject({ format: 'walker-content-bundle/v1', count: 1 });
    if (!('bundleHash' in bundle)) throw new Error('expected ContentBundle');

    // 3. 篡改 bundleHash 必须被拒绝
    await expect(service.importContent({ ...bundle, bundleHash: 'f'.repeat(64) })).rejects.toMatchObject({
      status: 400,
    });

    // 4. dryRun 预检绝不写盘
    const betaRaw = '---\ntitle: Beta\ntype: wise\n---\n\nBeta body\n';
    const dry = await service.importContent({ items: [{ slug: 'beta-post', raw: betaRaw }], dryRun: true });
    expect(dry).toMatchObject({ ok: true, dryRun: true, created: 1, updated: 0 });
    expect(store.has('beta-post')).toBe(false);
    expect(mutation.saveManual).not.toHaveBeenCalled();

    // 5. 正式导入新增 beta-post，同时 skip 已修改的 alpha-post
    const alphaModified = '---\ntitle: Alpha\ntype: wise\n---\n\nAlpha modified\n';
    const imported = await service.importContent({
      conflictPolicy: 'skip',
      items: [
        { slug: 'alpha-post', raw: alphaModified },
        { slug: 'beta-post', raw: betaRaw },
      ],
    });
    expect(imported).toMatchObject({ ok: true, dryRun: false, created: 1, skipped: 1, updated: 0 });
    expect(store.get('alpha-post')?.raw).toContain('Alpha body');
    expect(store.get('beta-post')?.raw).toContain('Beta body');
    expect(auditRecords.some((r) => r.action === 'content.import')).toBe(true);

    // 6. overwrite 策略覆盖 alpha-post，再按同内容导包幂等为 unchanged
    const overwritten = await service.importContent({
      conflictPolicy: 'overwrite',
      items: [{ slug: 'alpha-post', raw: alphaModified }],
    });
    expect(overwritten).toMatchObject({ ok: true, updated: 1, failed: 0 });
    expect(store.get('alpha-post')?.raw).toBe(alphaModified);

    const idempotent = await service.importContent({
      conflictPolicy: 'overwrite',
      items: [{ slug: 'alpha-post', raw: alphaModified }],
    });
    expect(idempotent).toMatchObject({ ok: true, unchanged: 1, updated: 0, created: 0 });
  } finally {
    await module.close();
  }
});

it('patchSeriesFrontmatter 仅增删改 series/seriesOrder，保留注释、其他字段、LF 与正文字节不变', () => {
  const original = [
    '---',
    'title: "保留标题"',
    '# YAML 注释必须原样保留',
    'date: 2026-10-01',
    'aiUsePolicy:',
    '  level: assisted',
    'series: "旧线"',
    'seriesOrder: 9',
    '---',
    '',
    '第一段正文  ',
    '---',
    '第二段保留空格和分隔线\n',
  ].join('\r\n');

  const renamed = patchSeriesFrontmatter(original, { series: '新线: v2', seriesOrder: 2 });
  expect(renamed).not.toContain('\r');
  expect(renamed).toContain('# YAML 注释必须原样保留');
  expect(renamed).toContain('aiUsePolicy:\n  level: assisted');
  expect(renamed).toContain('series: "新线: v2"\nseriesOrder: 2\n---');
  expect(renamed.endsWith('\n---\n\n第一段正文  \n---\n第二段保留空格和分隔线\n')).toBe(true);

  const dissolved = patchSeriesFrontmatter(renamed, { series: null, seriesOrder: null });
  expect(dissolved).not.toContain('series:');
  expect(dissolved).not.toContain('seriesOrder:');
  expect(dissolved).toContain('# YAML 注释必须原样保留');
  expect(dissolved.endsWith('\n---\n\n第一段正文  \n---\n第二段保留空格和分隔线\n')).toBe(true);

  const withoutSeries = '---\ntitle: 无系列\n---\n\nBody\n';
  const inserted = patchSeriesFrontmatter(withoutSeries, { series: '新加入', seriesOrder: 1 });
  expect(inserted).toBe('---\ntitle: 无系列\nseries: 新加入\nseriesOrder: 1\n---\n\nBody\n');
});

it('支持系列批量重排、重命名合并、解散与按系列导出合集/内容包', async () => {
  const makeDoc = (slug: string, title: string, date: string, series?: string, seriesOrder?: number): ContentFileDetail => {
    const fm = [
      '---',
      `title: "${title}"`,
      `date: ${date}`,
      'type: knowledge',
      ...(series ? [`series: ${series}`] : []),
      ...(seriesOrder !== undefined ? [`seriesOrder: ${seriesOrder}`] : []),
      '---',
      '',
      `${title} 正文内容\n`,
    ].join('\n');
    return {
      slug,
      title,
      type: 'knowledge',
      updatedAt: '2026-12-01T00:00:00.000Z',
      raw: fm,
      hash: createHash('sha256').update(fm, 'utf8').digest('hex'),
      ext: '.md',
    };
  };

  const store = new Map<string, ContentFileDetail>([
    ['untracked-s-a', makeDoc('untracked-s-a', '第一篇', '2026-10-01', '线甲', 3)],
    ['untracked-s-b', makeDoc('untracked-s-b', '第二篇', '2026-10-02', '线甲', 1)],
    ['untracked-s-c', makeDoc('untracked-s-c', '第三篇', '2026-10-03', '线甲')],
    ['untracked-s-t', makeDoc('untracked-s-t', '目标篇', '2026-09-01', '线乙', 5)],
  ]);
  const auditRecords: any[] = [];
  const mockPrisma = {
    getClient: vi.fn(() => ({
      auditRecord: {
        create: vi.fn(async ({ data }: any) => {
          auditRecords.push(data);
          return data;
        }),
      },
    })),
  };
  const files: ContentFileRepositoryPort = {
    async list() {
      return [...store.values()].map((d) => ({ slug: d.slug, title: d.title, type: d.type, updatedAt: d.updatedAt }));
    },
    async get(slug: string) { return store.get(slug) ?? null; },
    async save(slug: string, raw: string, expectedHash: string | null) {
      const existing = store.get(slug);
      if ((existing?.hash ?? null) !== expectedHash) throw new Error('hash-mismatch');
      const next: ContentFileDetail = {
        ...(existing ?? { slug, title: slug, type: 'knowledge', updatedAt: '2026-12-01T00:00:00.000Z', ext: '.md' }),
        raw,
        hash: createHash('sha256').update(raw, 'utf8').digest('hex'),
      };
      store.set(slug, next);
      return next;
    },
    async delete() { return true; },
  };
  const mutation = { saveManual: vi.fn() };

  const module = await Test.createTestingModule({
    providers: [
      ContentAdminService,
      { provide: CONTENT_FILE_REPOSITORY, useValue: files },
      { provide: CONTENT_MUTATION_SERVICE, useValue: mutation },
      { provide: PRISMA, useValue: mockPrisma },
    ],
  }).compile();

  try {
    const service = module.get(ContentAdminService);

    // 1. 参数与 404 校验
    await expect(service.mutateSeries({ action: 'reorder', series: '', orderedSlugs: [] })).rejects.toMatchObject({ status: 400 });
    await expect(service.mutateSeries({ action: 'reorder', series: '线甲', orderedSlugs: ['Bad Slug!'] })).rejects.toMatchObject({ status: 400 });
    await expect(service.mutateSeries({ action: 'reorder', series: '不存在', orderedSlugs: [] })).rejects.toMatchObject({ status: 404 });
    await expect(service.exportContent({ series: '不存在' })).rejects.toMatchObject({ status: 404, response: { code: 'series-not-found' } });

    // 2. reorder：指定部分 + 忽略未知 slug，未列出成员追加在末尾，分配连续 1..3
    const reordered = await service.mutateSeries({
      action: 'reorder',
      series: '线甲',
      orderedSlugs: ['untracked-s-c', 'unknown-slug', 'untracked-s-a'],
    });
    expect(reordered).toMatchObject({
      ok: true,
      action: 'reorder',
      series: '线甲',
      publishedRemote: false,
      affectedSlugs: ['untracked-s-c', 'untracked-s-a', 'untracked-s-b'],
    });
    expect(store.get('untracked-s-c')?.raw).toContain('seriesOrder: 1');
    expect(store.get('untracked-s-a')?.raw).toContain('seriesOrder: 2');
    expect(store.get('untracked-s-b')?.raw).toContain('seriesOrder: 3');
    expect(auditRecords.some((r) => r.action === 'content.series.reorder')).toBe(true);

    // 3. rename：并入已有目标系列「线乙」（已有成员排前，改名成员排后，统一 1..4）
    const renamed = await service.mutateSeries({ action: 'rename', from: '线甲', to: '线乙' });
    expect(renamed).toMatchObject({ ok: true, action: 'rename', series: '线乙' });
    expect(store.get('untracked-s-t')?.raw).toContain('seriesOrder: 1');
    expect(store.get('untracked-s-c')?.raw).toContain('series: 线乙\nseriesOrder: 2');
    expect(store.get('untracked-s-a')?.raw).toContain('series: 线乙\nseriesOrder: 3');
    expect(store.get('untracked-s-b')?.raw).toContain('series: 线乙\nseriesOrder: 4');

    // 4. 按系列导出 markdown 合集与 bundle
    const mdExport = await service.exportContent({ series: '线乙', format: 'markdown' });
    expect(mdExport).toMatchObject({
      format: 'walker-series-markdown/v1',
      series: '线乙',
      count: 4,
      slugs: ['untracked-s-t', 'untracked-s-c', 'untracked-s-a', 'untracked-s-b'],
    });
    if (!('markdown' in mdExport)) throw new Error('expected SeriesMarkdownExport');
    expect(mdExport.markdown).toContain('# 线乙\n\n> 共 4 篇');
    expect(mdExport.markdown).toContain('## 1. 目标篇\n\n目标篇 正文内容');

    const bundleExport = await service.exportContent({ series: '线乙', format: 'bundle' });
    expect(bundleExport).toMatchObject({ format: 'walker-content-bundle/v1', series: '线乙', count: 4 });
    const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    expect(verifyContentBundle(bundleExport, sha).ok).toBe(true);

    // 5. dissolve：移除 series 和 seriesOrder
    const dissolved = await service.mutateSeries({ action: 'dissolve', series: '线乙' });
    expect(dissolved).toMatchObject({ ok: true, action: 'dissolve', series: '线乙', affectedSlugs: ['untracked-s-t', 'untracked-s-c', 'untracked-s-a', 'untracked-s-b'] });
    for (const d of store.values()) {
      expect(d.raw).not.toContain('series:');
      expect(d.raw).not.toContain('seriesOrder:');
    }
    expect(auditRecords.some((r) => r.action === 'content.series.dissolve')).toBe(true);
  } finally {
    await module.close();
  }
});

it('mutateSeries 在真实 Git 仓库中分离原子提交已入库文章与本地未入库草稿，并在冲突/失败时抛出 409/502', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-series-svc-'));
  const bareDir = path.join(tmpRoot, 'origin.git');
  const macClone = path.join(tmpRoot, 'mac');
  const serverClone = path.join(tmpRoot, 'server');

  try {
    await fs.mkdir(bareDir, { recursive: true });
    await git(bareDir, ['init', '--bare', '--initial-branch=main']);
    await git(tmpRoot, ['clone', bareDir, macClone]);
    await git(macClone, ['config', 'user.name', 'Mac']);
    await git(macClone, ['config', 'user.email', 'mac@example.com']);
    await git(macClone, ['config', 'core.autocrlf', 'false']);
    await fs.mkdir(path.join(macClone, 'content/log'), { recursive: true });
    await fs.writeFile(path.join(macClone, 'content/log/tracked-1.md'), '---\ntitle: T1\ndate: 2026-10-01\nseries: 真实线\nseriesOrder: 2\n---\n\nT1\n', 'utf8');
    await fs.writeFile(path.join(macClone, 'content/log/tracked-2.md'), '---\ntitle: T2\ndate: 2026-10-02\nseries: 真实线\nseriesOrder: 1\n---\n\nT2\n', 'utf8');
    await git(macClone, ['add', '.']);
    await git(macClone, ['commit', '-m', 'seed tracked']);
    await git(macClone, ['push', '-u', 'origin', 'main']);

    await git(tmpRoot, ['clone', bareDir, serverClone]);
    await git(serverClone, ['config', 'user.name', 'Walker']);
    await git(serverClone, ['config', 'user.email', 'walker@iwalk.pro']);
    await git(serverClone, ['config', 'core.autocrlf', 'false']);
    // 写入一篇未入库的本地草稿同属「真实线」
    await fs.writeFile(path.join(serverClone, 'content/log/local-draft.md'), '---\ntitle: Draft\ndate: 2026-10-03\nseries: 真实线\nseriesOrder: 3\n---\n\nDraft\n', 'utf8');

    vi.stubEnv('WALKER_CONTENT_REPO_DIR', serverClone);
    vi.stubEnv('CONTENT_LOG_DIR', path.join(serverClone, 'content/log'));

    const scheduleSnapshotSync = vi.fn();
    const module = await Test.createTestingModule({
      providers: [
        ContentAdminService,
        { provide: CONTENT_FILE_REPOSITORY, useClass: FsContentFileRepository },
        { provide: CONTENT_MUTATION_SERVICE, useValue: { saveManual: vi.fn() } },
        { provide: ContentSyncService, useValue: { scheduleSnapshotSync } },
      ],
    }).compile();

    try {
      const service = module.get(ContentAdminService);

      // 重排：tracked-1(1), local-draft(2), tracked-2(3)
      const res = await service.mutateSeries({
        action: 'reorder',
        series: '真实线',
        orderedSlugs: ['tracked-1', 'local-draft', 'tracked-2'],
      });
      expect(res.ok).toBe(true);
      expect(res.publishedRemote).toBe(true);
      expect(res.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(scheduleSnapshotSync).toHaveBeenCalledTimes(1);

      // 远端只含 tracked-1 与 tracked-2，绝不泄露 local-draft
      const mainFiles = (await git(bareDir, ['ls-tree', '-r', '--name-only', 'refs/heads/main'])).split('\n');
      expect(mainFiles).toContain('content/log/tracked-1.md');
      expect(mainFiles).toContain('content/log/tracked-2.md');
      expect(mainFiles).not.toContain('content/log/local-draft.md');
      expect(await git(bareDir, ['show', 'refs/heads/main:content/log/tracked-1.md'])).toContain('seriesOrder: 1');
      expect(await git(bareDir, ['show', 'refs/heads/main:content/log/tracked-2.md'])).toContain('seriesOrder: 3');
      expect(await fs.readFile(path.join(serverClone, 'content/log/local-draft.md'), 'utf8')).toContain('seriesOrder: 2');

      // 远端先行修改 tracked-2 触发 409 冲突，local-draft 也不得被改写
      await git(macClone, ['pull', '--ff-only', 'origin', 'main']);
      await fs.writeFile(path.join(macClone, 'content/log/tracked-2.md'), '---\ntitle: T2 Mac\ndate: 2026-10-02\nseries: 真实线\nseriesOrder: 3\n---\n\nMac edit\n', 'utf8');
      await git(macClone, ['add', '.']);
      await git(macClone, ['commit', '-m', 'mac edit']);
      await git(macClone, ['push', 'origin', 'main']);

      await expect(service.mutateSeries({ action: 'rename', from: '真实线', to: '冲突线' })).rejects.toMatchObject({ status: 409 });
      expect(await fs.readFile(path.join(serverClone, 'content/log/local-draft.md'), 'utf8')).toContain('series: 真实线');

      // 远端不可达触发 502
      await git(serverClone, ['remote', 'set-url', 'origin', path.join(tmpRoot, 'missing.git')]);
      await expect(service.mutateSeries({ action: 'dissolve', series: '真实线' })).rejects.toMatchObject({ status: 502 });
    } finally {
      await module.close();
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
