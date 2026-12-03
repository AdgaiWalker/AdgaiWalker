import 'reflect-metadata';
import {
  createHash } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterEach,
  describe,
  expect,
  it,
  vi } from 'vitest';
import { FsContentFileRepository, parseFrontmatterSafe, type ContentFileDetail } from '../adapters/fs-content-file.repository';
import { ContentMutationService } from '../content-mutation/content-mutation.service';
import { ContentAdminController } from './content-admin.controller';
import { ContentAdminService } from './content-admin.service';

const files = {
  list: async () => [
    {
      slug: 'hello-world',
      title: '你好',
      type: 'knowledge',
      updatedAt: '2026-08-12T00:00:00.000Z',
    },
  ],
  listDocuments: async () => [
    {
      slug: 'hello-world',
      title: '你好',
      type: 'knowledge',
      updatedAt: '2026-08-12T00:00:00.000Z',
      raw: 'text',
      hash: 'a'.repeat(64),
      ext: '.md' as const,
      frontmatter: { title: '你好', type: 'knowledge' },
      body: 'text',
    },
  ],
  get: async (slug: string) => slug === 'hello-world' ? { slug, title: slug, type: 'knowledge', updatedAt: '2026-09-25T00:00:00.000Z', raw: 'text', hash: 'a'.repeat(64), ext: '.md' } : null,
  save: async (slug: string, raw: string, expectedHash: string | null) => {
    savedExpectedHash = expectedHash;
    return { slug, title: slug, type: 'knowledge', updatedAt: '2026-09-25T00:00:00.000Z', raw, hash: expectedHash ?? 'b'.repeat(64), ext: '.md' };
  },
  delete: async (slug: string) => slug === 'hello-world',
} as unknown as FsContentFileRepository;
let savedExpectedHash: string | null | undefined;
const mutation = {
  async saveManual(input: { slug: string; raw: string; expectedHash: string | null }) {
    savedExpectedHash = input.expectedHash;
    return { slug: input.slug, title: input.slug, type: 'knowledge', updatedAt: '2026-09-25T00:00:00.000Z', raw: input.raw, hash: input.expectedHash ?? 'b'.repeat(64), ext: '.md' as const };
  },
};

@Module({
  controllers: [ContentAdminController],
  providers: [
    ContentAdminService,
    { provide: FsContentFileRepository, useValue: files },
    { provide: ContentMutationService, useValue: mutation },
  ],
})
class ContentAdminTestModule {}

describe('ContentAdminController dependency injection', () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    vi.unstubAllEnvs();
  });

  it('通过 Nest 容器注入服务并读取内容详情', async () => {
    const app = await NestFactory.createApplicationContext(
      ContentAdminTestModule,
      { logger: false },
    );
    close = () => app.close();

    const controller = app.get(ContentAdminController);
    await expect(controller.get('hello-world')).resolves.toMatchObject({
      slug: 'hello-world',
      raw: 'text',
    });
  });

  it('保存请求必须显式带 expectedHash 并把它传给受控变更服务', async () => {
    const app = await NestFactory.createApplicationContext(ContentAdminTestModule, { logger: false });
    close = () => app.close();
    const controller = app.get(ContentAdminController);
    const raw = '---\ntitle: 更新\ntype: knowledge\n---\n正文';

    expect(() => controller.save('hello-world', { raw })).toThrow(/expectedHash/);
    await expect(controller.save('hello-world', { raw, expectedHash: 'a'.repeat(64) }))
      .resolves.toMatchObject({ hash: 'a'.repeat(64), raw });
    expect(savedExpectedHash).toBe('a'.repeat(64));
  });

  it('支持调用 DELETE :slug 删除内容并校验 mode，且暴露 export / import 路由', async () => {
    const app = await NestFactory.createApplicationContext(ContentAdminTestModule, { logger: false });
    close = () => app.close();
    const controller = app.get(ContentAdminController);

    expect(() => controller.delete('hello-world', 'invalid-mode')).toThrow();
    await expect(controller.exportDocs('hello-world')).resolves.toMatchObject({ slug: 'hello-world', raw: 'text' });
    await expect(controller.exportDocs()).resolves.toMatchObject({ format: 'walker-content-bundle/v1', count: 1 });
    await expect(controller.importDocs({ items: [{ slug: 'new-post', raw: '---\ntitle: N\n---\nbody\n' }], dryRun: true }))
      .resolves.toMatchObject({ ok: true, dryRun: true, created: 1 });

    await expect(controller.delete('hello-world')).resolves.toMatchObject({
      ok: true,
      slug: 'hello-world',
      scope: 'local-draft',
    });
  });

  it('支持 POST /admin/content/series 与 GET /admin/content/export?series=...&format=bundle|markdown', async () => {
    const store = new Map<string, ContentFileDetail>([
      [
        'ctrl-s1',
        {
          slug: 'ctrl-s1',
          title: '系列一',
          type: 'knowledge',
          updatedAt: '2026-12-01T00:00:00.000Z',
          raw: '---\ntitle: 系列一\ndate: 2026-12-01\nseries: 控制线\nseriesOrder: 2\n---\n\n内容一\n',
          hash: createHash('sha256').update('---\ntitle: 系列一\ndate: 2026-12-01\nseries: 控制线\nseriesOrder: 2\n---\n\n内容一\n', 'utf8').digest('hex'),
          ext: '.md',
        },
      ],
      [
        'ctrl-s2',
        {
          slug: 'ctrl-s2',
          title: '系列二',
          type: 'knowledge',
          updatedAt: '2026-12-01T00:00:00.000Z',
          raw: '---\ntitle: 系列二\ndate: 2026-12-02\nseries: 控制线\nseriesOrder: 1\n---\n\n内容二\n',
          hash: createHash('sha256').update('---\ntitle: 系列二\ndate: 2026-12-02\nseries: 控制线\nseriesOrder: 1\n---\n\n内容二\n', 'utf8').digest('hex'),
          ext: '.md',
        },
      ],
    ]);
    const repo = {
      list: async () => [...store.values()].map((d) => ({ slug: d.slug, title: d.title, type: d.type, updatedAt: d.updatedAt })),
      listDocuments: async () =>
        [...store.values()].map((d) => {
          const { data, content } = parseFrontmatterSafe(d.raw);
          return { ...d, frontmatter: data, body: content };
        }),
      get: async (slug: string) => store.get(slug) ?? null,
      save: async (slug: string, raw: string, expectedHash: string | null) => {
        const cur = store.get(slug);
        if ((cur?.hash ?? null) !== expectedHash) throw new Error('conflict');
        const next: ContentFileDetail = {
          ...(cur ?? { slug, title: slug, type: 'knowledge', updatedAt: '2026-12-01T00:00:00.000Z', ext: '.md' }),
          raw,
          hash: createHash('sha256').update(raw, 'utf8').digest('hex'),
        };
        store.set(slug, next);
        return next;
      },
      delete: async () => true,
    } as unknown as FsContentFileRepository;

    @Module({
      controllers: [ContentAdminController],
      providers: [
        ContentAdminService,
        { provide: FsContentFileRepository, useValue: repo },
        {
          provide: ContentMutationService,
          useValue: {
            saveManual: async (input: { slug: string; raw: string; expectedHash: string | null }) =>
              repo.save(input.slug, input.raw, input.expectedHash),
          },
        },
      ],
    })
    class SeriesCtrlTestModule {}

    const app = await NestFactory.createApplicationContext(SeriesCtrlTestModule, { logger: false });
    close = () => app.close();
    const controller = app.get(ContentAdminController);

    expect(() => controller.exportDocs(undefined, '控制线', 'xml')).toThrow(/format/);

    await expect(controller.exportDocs(undefined, '控制线', 'markdown')).resolves.toMatchObject({
      format: 'walker-series-markdown/v1',
      series: '控制线',
      slugs: ['ctrl-s2', 'ctrl-s1'],
    });
    await expect(controller.exportDocs(undefined, '控制线', 'bundle')).resolves.toMatchObject({
      format: 'walker-content-bundle/v1',
      series: '控制线',
      count: 2,
    });
    await expect(
      controller.mutateSeries({ action: 'reorder', series: '控制线', orderedSlugs: ['ctrl-s1', 'ctrl-s2'] }),
    ).resolves.toMatchObject({
      ok: true,
      action: 'reorder',
      series: '控制线',
      affectedSlugs: ['ctrl-s1', 'ctrl-s2'],
    });
    await expect(controller.exportDocs(undefined, '控制线', 'markdown')).resolves.toMatchObject({
      slugs: ['ctrl-s1', 'ctrl-s2'],
    });
  });
});
