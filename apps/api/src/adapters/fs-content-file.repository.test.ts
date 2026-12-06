import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsContentFileRepository } from './fs-content-file.repository';

describe('FsContentFileRepository', () => {
  let dir: string;
  let prev: string | undefined;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-content-'));
    prev = process.env.CONTENT_LOG_DIR;
    process.env.CONTENT_LOG_DIR = dir;
    await fs.writeFile(
      path.join(dir, 'hello-world.md'),
      '---\ntitle: 你好\ntype: knowledge\n---\n\n正文\n',
      'utf8',
    );
  });

  afterEach(async () => {
    if (prev === undefined) delete process.env.CONTENT_LOG_DIR;
    else process.env.CONTENT_LOG_DIR = prev;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('list/get/save 读写真实文件', async () => {
    const repo = new FsContentFileRepository();
    const list = await repo.list();
    expect(list.some((i) => i.slug === 'hello-world')).toBe(true);
    const doc = await repo.get('hello-world');
    expect(doc?.title).toBe('你好');
    const saved = await repo.save(
      'hello-world',
      '---\ntitle: 新标题\ntype: knowledge\n---\n\n更新\n',
      (await repo.get('hello-world'))!.hash,
    );
    expect(saved.title).toBe('新标题');
    const raw = await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8');
    expect(raw).toContain('新标题');
  });

  it('两个仓储实例对同一旧版本并发保存时恰好一个成功', async () => {
    const original = await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8');
    const expectedHash = createHash('sha256').update(original).digest('hex');
    const first = new FsContentFileRepository();
    const second = new FsContentFileRepository();

    const results = await Promise.allSettled([
      first.save('hello-world', '---\ntitle: 第一份\ntype: knowledge\n---\n\n第一份\n', expectedHash),
      second.save('hello-world', '---\ntitle: 第二份\ntype: knowledge\n---\n\n第二份\n', expectedHash),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const saved = await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8');
    expect(['第一份', '第二份'].some((title) => saved.includes(`title: ${title}`))).toBe(true);
  });

  it('expectedHash 与当前正文不匹配时拒绝覆盖', async () => {
    const original = await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8');
    const repo = new FsContentFileRepository();

    await expect(repo.save(
      'hello-world',
      '---\ntitle: 过期修改\ntype: knowledge\n---\n\n不得覆盖\n',
      'f'.repeat(64),
    )).rejects.toMatchObject({ response: { code: 'content-version-conflict' } });
    expect(await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8')).toBe(original);
  });

  it('expectedHash 为 null 时只允许创建不存在的 slug', async () => {
    const repo = new FsContentFileRepository();
    const raw = '---\ntitle: 新文章\ntype: knowledge\n---\n\n新正文\n';
    const created = await repo.save('new-article', raw, null);

    expect(created.hash).toBe(createHash('sha256').update(raw).digest('hex'));
    await expect(repo.save('new-article', `${raw}第二次`, null))
      .rejects.toMatchObject({ response: { code: 'content-version-conflict' } });
    expect(await fs.readFile(path.join(dir, 'new-article.md'), 'utf8')).toBe(raw);
  });

  it('拒绝不支持的 slug 且不触碰内容目录外文件', async () => {
    const repo = new FsContentFileRepository();
    await expect(repo.save('../outside', '---\ntitle: x\n---', null))
      .rejects.toMatchObject({ response: { code: 'invalid-slug' } });
    await expect(repo.save('Hello-World', '---\ntitle: x\n---', null))
      .rejects.toMatchObject({ response: { code: 'invalid-slug' } });
    expect(await fs.readdir(dir)).toEqual(['hello-world.md']);
  });

  it('原子替换失败时原文仍完整可读且临时文件被清理', async () => {
    const repo = new FsContentFileRepository();
    const original = await repo.get('hello-world');
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('replace-failed'));

    try {
      await expect(repo.save(
        'hello-world',
        '---\ntitle: 未替换\ntype: knowledge\n---\n\n新正文\n',
        original!.hash,
      )).rejects.toThrow('replace-failed');
    } finally {
      rename.mockRestore();
    }

    expect(await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8')).toBe(original?.raw);
    expect((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('临时文件写入失败时不会暴露部分正文', async () => {
    const repo = new FsContentFileRepository();
    const original = await repo.get('hello-world');
    const open = vi.spyOn(fs, 'open').mockImplementation(async (filePath) => {
      await fs.writeFile(filePath, '部分正文', { flag: 'wx' });
      return {
        writeFile: async () => { throw new Error('write-failed'); },
        sync: async () => undefined,
        close: async () => undefined,
      } as unknown as Awaited<ReturnType<typeof fs.open>>;
    });

    try {
      await expect(repo.save(
        'hello-world',
        '---\ntitle: 未完整写入\ntype: knowledge\n---\n\n正文\n',
        original!.hash,
      )).rejects.toThrow('write-failed');
    } finally {
      open.mockRestore();
    }

    expect(await fs.readFile(path.join(dir, 'hello-world.md'), 'utf8')).toBe(original?.raw);
    expect((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('支持删除存在的内容文件且不存在时返回 false', async () => {
    const repo = new FsContentFileRepository();
    expect(await repo.delete('non-existent')).toBe(false);
    expect(await repo.delete('hello-world')).toBe(true);
    expect(await repo.get('hello-world')).toBeNull();
    expect(await repo.delete('hello-world')).toBe(false);
  });

  it('保存与读取统一归一化为 LF，Windows CRLF 文件产生与 LF 一致的 hash', async () => {
    const repo = new FsContentFileRepository();
    const lfText = '---\ntitle: 换行\ntype: knowledge\n---\n\n第一行\n第二行\n';
    const crlfText = lfText.replace(/\n/g, '\r\n');
    const lfHash = createHash('sha256').update(lfText, 'utf8').digest('hex');

    await fs.writeFile(path.join(dir, 'crlf-file.md'), crlfText, 'utf8');
    const loaded = await repo.get('crlf-file');
    expect(loaded?.raw).toBe(lfText);
    expect(loaded?.hash).toBe(lfHash);

    const saved = await repo.save('saved-crlf', crlfText, null);
    expect(saved.hash).toBe(lfHash);
    expect(await fs.readFile(path.join(dir, 'saved-crlf.md'), 'utf8')).toBe(lfText);
  });

  it('stat 匹配时命中缓存不重复读盘，并在编辑或删除后立即失效/驱逐', async () => {
    const repo = new FsContentFileRepository();
    const readSpy = vi.spyOn(fs, 'readFile');
    try {
      const firstList = await repo.listDocuments();
      expect(firstList).toHaveLength(1);
      expect(readSpy).toHaveBeenCalledTimes(1);

      // 浅拷贝隔离：外部修改 frontmatter 不污染缓存
      firstList[0]!.frontmatter.title = '被外部篡改';

      const secondList = await repo.listDocuments();
      const singleDoc = await repo.getDocument('hello-world');
      expect(readSpy).toHaveBeenCalledTimes(1);
      expect(secondList[0]!.frontmatter.title).toBe('你好');
      expect(singleDoc?.frontmatter.title).toBe('你好');

      // save() 更新磁盘并刷新缓存，无需额外 readFile 即可读到新内容
      const saved = await repo.save(
        'hello-world',
        '---\ntitle: 缓存已更新\ntype: knowledge\n---\n\n新内容\n',
        singleDoc!.hash,
      );
      expect(saved.title).toBe('缓存已更新');
      const callsAfterSave = readSpy.mock.calls.length;
      const afterSave = await repo.getDocument('hello-world');
      expect(afterSave?.title).toBe('缓存已更新');
      expect(readSpy).toHaveBeenCalledTimes(callsAfterSave);

      // 外部写入改变文件大小/mtime 后缓存立即失效并重新读盘
      await fs.writeFile(
        path.join(dir, 'hello-world.md'),
        '---\ntitle: 外部修改\ntype: knowledge\n---\n\n外部修改后的更长正文\n',
        'utf8',
      );
      const afterExternalEdit = await repo.listDocuments();
      expect(afterExternalEdit[0]?.title).toBe('外部修改');
      expect(readSpy.mock.calls.length).toBeGreaterThan(callsAfterSave);

      // delete() 驱逐缓存；外部删除也会在 listDocuments() 时修剪缓存
      await repo.save('to-delete', '---\ntitle: 待删\ntype: knowledge\n---\n\n正文\n', null);
      expect(await repo.delete('to-delete')).toBe(true);
      expect(await repo.getDocument('to-delete')).toBeNull();

      await fs.unlink(path.join(dir, 'hello-world.md'));
      expect(await repo.listDocuments()).toEqual([]);
      expect(await repo.getDocument('hello-world')).toBeNull();
    } finally {
      readSpy.mockRestore();
    }
  });
});
