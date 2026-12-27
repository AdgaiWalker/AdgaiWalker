import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publicManifest } from '@walker/shared/ops';
import { afterAll, expect, it, vi } from 'vitest';
import { FsPublicSnapshotRepository } from './fs-public-snapshot.repository';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-snapshot-'));
const repo = new FsPublicSnapshotRepository(root);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const source = (body: string) => ({ slug: 'post', title: '标题', updated: '2026-09-22', summary: '摘要', body, tags: ['a'], type: 'knowledge', visibility: 'public', published: true, aiUsePolicy: { readable: true, citable: true } });

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('坏快照不切换指针，未发布编辑不会被读成公开版本', async () => {
  await expect(repo.readActive()).rejects.toThrow('snapshot-unavailable');
  const first = publicManifest([source('已核验正文')], hash);
  await repo.publish(first);
  await expect(repo.publish({ ...first, collectionHash: 'a'.repeat(64) })).rejects.toThrow('snapshot-hash-mismatch');
  expect((await repo.readActive()).items[0]?.body).toBe('已核验正文');
  fs.writeFileSync(path.join(root, 'snapshots', `${first.collectionHash}.json`), '半截');
  await expect(repo.readActive()).rejects.toThrow('snapshot-unavailable');
  fs.writeFileSync(path.join(root, 'workspace-edit.md'), '未发布编辑');
  fs.writeFileSync(path.join(root, 'snapshots', `${first.collectionHash}.json`), JSON.stringify(first));
  expect((await repo.readActive()).items[0]?.body).toBe('已核验正文');
  expect(JSON.stringify(await repo.readActive())).not.toContain('未发布编辑');

  const pointerPath = path.join(root, 'active.json');
  const savedPointer = fs.readFileSync(pointerPath, 'utf8');
  fs.writeFileSync(pointerPath, '{broken-json');
  await expect(repo.readActive()).rejects.toThrow('snapshot-unavailable');
  fs.writeFileSync(pointerPath, savedPointer);
  expect((await repo.readActive()).collectionHash).toBe(first.collectionHash);
});

it('readActive 与 readDeniedSlugs 命中 stat 缓存并保持 fail-closed 立即失效', async () => {
  const fsp = await import('node:fs/promises');
  const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-snap-cache-'));
  const localRepo = new FsPublicSnapshotRepository(localRoot);
  try {
    const snap = publicManifest([source('缓存正文')], hash);
    await localRepo.publish(snap);

    const readSpy = vi.spyOn(fsp.default, 'readFile');
    const firstSnap = await localRepo.readActive();
    const secondSnap = await localRepo.readActive();
    expect(secondSnap).toBe(firstSnap);
    // 每次仅读 active.json（共 2 次），不重复读取快照本体 JSON
    expect(readSpy).toHaveBeenCalledTimes(2);

    // deny.json ENOENT 时返回同一空集合引用，仅需 1 次 stat 而不触发 readFile
    const d1 = await localRepo.readDeniedSlugs();
    const d2 = await localRepo.readDeniedSlugs();
    expect(d1).toBe(d2);
    expect(readSpy).toHaveBeenCalledTimes(2);

    // 写入 deny.json 立即失效并读出撤销 slug；再次调用复用同一 Set 引用
    fs.writeFileSync(path.join(localRoot, 'deny.json'), JSON.stringify({ slugs: ['post'] }));
    const d3 = await localRepo.readDeniedSlugs();
    const d4 = await localRepo.readDeniedSlugs();
    expect(d3).not.toBe(d1);
    expect(d3).toBe(d4);
    expect(d3 !== 'deny-all' && d3.has('post')).toBe(true);
    expect(readSpy).toHaveBeenCalledTimes(3);

    // 损坏 deny.json 立即 fail-closed 为 deny-all；删除后立即恢复空集合引用
    fs.writeFileSync(path.join(localRoot, 'deny.json'), '{bad');
    expect(await localRepo.readDeniedSlugs()).toBe('deny-all');
    fs.rmSync(path.join(localRoot, 'deny.json'));
    expect(await localRepo.readDeniedSlugs()).toBe(d1);

    readSpy.mockRestore();
  } finally {
    fs.rmSync(localRoot, { recursive: true, force: true });
  }
});
