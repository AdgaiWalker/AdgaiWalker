import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { publicManifest, type PublicSnapshotSource } from '@walker/shared/ops';
import { readDenyState } from './plugins/knowledge-loader.js';
import { KnowledgeService } from './plugins/knowledge.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeDevContent(items: unknown[]): string {
  const dir = makeTempDir('walker-agent-dev-');
  const file = path.join(dir, 'content.json');
  writeFileSync(file, JSON.stringify({ items }), 'utf8');
  return file;
}

function writeSnapshotRoot(sources: PublicSnapshotSource[]): string {
  const root = makeTempDir('walker-agent-snap-');
  const manifest = publicManifest(sources, sha);
  mkdirSync(path.join(root, 'snapshots'), { recursive: true });
  writeFileSync(path.join(root, 'snapshots', `${manifest.collectionHash}.json`), JSON.stringify(manifest));
  writeFileSync(path.join(root, 'active.json'), JSON.stringify({ collectionHash: manifest.collectionHash }));
  return root;
}

const loadDev = (items: unknown[]) => new KnowledgeService(new Context(), { contentPath: writeDevContent(items), watch: false });
const loadSnap = (root: string) => new KnowledgeService(new Context(), { snapshotDir: root, watch: false });

describe('knowledge（dev 模式 aiUsePolicy 与空索引保护）', () => {
  const devItems = [
    { slug: 'evaluate-ai-tools', title: '评估 AI 工具的三步法', summary: '最小场景、连续三次、记录卡点', tags: ['AI', '工具'], domain: 'ai', form: 'tutorial', intent: 'teach', body: '正文…', aiUsePolicy: { readable: true, citable: true } },
    { slug: 'weekly-report', title: '周报自动化', summary: '用 AI 写周报的流程', tags: ['写作'], domain: 'productivity', body: '正文…', aiUsePolicy: { readable: true, citable: true } },
    { slug: 'private-diary', title: '私人日记', summary: '不可读内容', tags: [], body: '脆弱内容', aiUsePolicy: { readable: false, citable: false } },
    { slug: 'background-only', title: '背景阅读', summary: '可读但不可引用', tags: [], body: '仅背景', aiUsePolicy: { readable: true, citable: false } },
  ];

  it('readable=false 不入索引；空索引拒绝启动', () => {
    expect(loadDev(devItems).get('private-diary')).toBeNull();
    expect(() => loadDev([{ slug: 'x', title: 'x', aiUsePolicy: { readable: false } }])).toThrow('拒绝空索引启动');
  });

  it('search 只返回 citable 并带理由；get 放行 readable；methodology 按 domain 聚合', () => {
    const svc = loadDev(devItems);
    const hits = svc.search('AI 工具');
    expect(hits[0]).toMatchObject({ slug: 'evaluate-ai-tools' });
    expect(hits[0]!.why.length).toBeGreaterThan(0);
    expect(svc.search('背景阅读')).toEqual([]);
    expect(svc.get('background-only')?.slug).toBe('background-only');
    expect(svc.methodology()[0]!.domain).toBe('ai');
    expect(svc.citableList().map((e) => e.slug)).toEqual(['evaluate-ai-tools', 'weekly-report']);
  });
});

describe('knowledge（公开快照模式与 deny.json fail-closed）', () => {
  const snapSources: PublicSnapshotSource[] = [
    { slug: 'keep-me', title: '保留', updated: '2026-09-01', summary: '保留摘要', body: '保留正文', tags: ['t'], type: 'log', visibility: 'public', published: true, aiUsePolicy: { readable: true, citable: true } },
    { slug: 'revoke-me', title: '撤销', updated: '2026-09-02', summary: '撤销摘要', body: '撤销正文', tags: [], type: 'log', visibility: 'public', published: true, aiUsePolicy: { readable: true, citable: true } },
    { slug: 'not-readable', title: '不可读', updated: '2026-09-03', summary: '不可读摘要', body: '不可读正文', tags: [], type: 'log', visibility: 'public', published: true, aiUsePolicy: { readable: false, citable: false } },
  ];

  it('读取已核验基线；无基线或指针损坏 fail-closed 拒绝启动', () => {
    const svc = loadSnap(writeSnapshotRoot(snapSources));
    expect(svc.citableList().map((e) => e.slug).sort()).toEqual(['keep-me', 'revoke-me']);
    expect(svc.get('not-readable')).toBeNull();

    const empty = makeTempDir('walker-agent-nobase-');
    expect(() => loadSnap(empty)).toThrow('snapshot-unavailable');
    writeFileSync(path.join(empty, 'active.json'), '{ broken');
    expect(() => loadSnap(empty)).toThrow('snapshot-unavailable');
  });

  it('deny.json 逐问生效：收窄、损坏全撤 fail-closed、删后恢复；contentPath 不受影响', () => {
    const root = writeSnapshotRoot(snapSources);
    const svc = loadSnap(root);
    expect(svc.search('撤销')).toHaveLength(1);

    writeFileSync(path.join(root, 'deny.json'), JSON.stringify({ slugs: ['revoke-me'] }));
    expect(svc.search('撤销')).toEqual([]);
    expect(svc.get('revoke-me')).toBeNull();
    expect(svc.neighbors('revoke-me')).toBeNull();
    expect(svc.citableList().map((e) => e.slug)).toEqual(['keep-me']);

    writeFileSync(path.join(root, 'deny.json'), '{ nope');
    expect([svc.search('保留'), svc.get('keep-me'), svc.citableList()]).toEqual([[], null, []]);

    rmSync(path.join(root, 'deny.json'));
    expect(svc.citableList()).toHaveLength(2);

    writeFileSync(path.join(root, 'deny.json'), JSON.stringify({ slugs: ['keep-me'] }));
    const devSvc = loadDev([{ slug: 'keep-me', title: '保留', summary: 's', tags: [], body: 'b', aiUsePolicy: { readable: true, citable: true } }]);
    expect(devSvc.get('keep-me')?.slug).toBe('keep-me');
    expect(existsSync(path.join(root, 'deny.json'))).toBe(true);
  });
});

describe('MCP neighbors（沿正文互引导航）', () => {
  const graphItems = [
    { slug: 'a', title: 'A', summary: 'a 摘要', tags: ['AI'], body: '正文引用 [[b]]、[[bg]]、[[secret]]', aiUsePolicy: { readable: true, citable: true } },
    { slug: 'b', title: 'B', summary: 'b 摘要', tags: ['AI'], body: '指向 [[d]]', aiUsePolicy: { readable: true, citable: true } },
    { slug: 'd', title: 'D', summary: 'd 摘要', tags: [], body: '', aiUsePolicy: { readable: true, citable: true } },
    { slug: 'bg', title: '背景', summary: '不该外泄的摘要', tags: [], body: '', aiUsePolicy: { readable: true, citable: false } },
    { slug: 'secret', title: '不可读', summary: '绝不该出现', tags: [], body: '', aiUsePolicy: { readable: false, citable: false } },
  ];
  const ids = (res: NonNullable<ReturnType<KnowledgeService['neighbors']>>) => res.nodes.map((n) => n.slug || n.title).sort();

  it('无向按深度 1–5 展开，隐藏不可引用摘要与不可读正文，未知 slug 返回 null', () => {
    const svc = loadDev(graphItems);
    const one = svc.neighbors('a', 1)!;
    const two = svc.neighbors('a', 2)!;
    expect(one.depth).toBe(1);
    expect(ids(one)).toContain('b');
    expect(ids(one)).not.toContain('d');
    expect(ids(two)).toContain('d');
    expect(ids(svc.neighbors('b', 1)!)).toContain('a');

    const bg = one.nodes.find((n) => n.slug === 'bg');
    expect(bg).toMatchObject({ citable: false, title: '背景' });
    expect(bg?.summary).toBeUndefined();
    expect(one.nodes.find((n) => n.slug === 'b')).toMatchObject({ citable: true, summary: 'b 摘要' });
    const ghost = one.nodes.find((n) => n.kind === 'ghost');
    expect(ghost).toMatchObject({ slug: 'secret', title: 'secret', citable: false });
    expect(ghost?.summary).toBeUndefined();

    expect(one.center.slug).toBe('a');
    expect(one.edges.some((e) => e.source === 'note:a')).toBe(true);
    expect(svc.neighbors('不存在')).toBeNull();
    expect([svc.neighbors('a', 99)!.depth, svc.neighbors('a', 0)!.depth]).toEqual([5, 1]);
  });
});

describe('性能优化契约：stat 缓存 deny.json 与预索引 search', () => {
  it('readDenyState 缺失走单次 statSync(ENOENT)，命中缓存零重复 readFileSync，改写/损坏/删除即时失效', () => {
    const dir = makeTempDir('walker-agent-deny-cache-');
    const denyFile = path.join(dir, 'deny.json');
    const statSpy = vi.spyOn(fs, 'statSync');
    const readSpy = vi.spyOn(fs, 'readFileSync');

    expect(readDenyState(dir)).toEqual(new Set());
    expect(statSpy).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledTimes(0);

    writeFileSync(denyFile, JSON.stringify({ slugs: ['alpha'] }));
    for (let i = 0; i < 5; i++) {
      expect(readDenyState(dir)).toEqual(new Set(['alpha']));
    }
    expect(readSpy).toHaveBeenCalledTimes(1);

    writeFileSync(denyFile, JSON.stringify({ slugs: ['alpha', 'beta'] }));
    expect(readDenyState(dir)).toEqual(new Set(['alpha', 'beta']));
    expect(readSpy).toHaveBeenCalledTimes(2);

    writeFileSync(denyFile, '{ broken');
    expect(readDenyState(dir)).toBe('deny-all');
    expect(readDenyState(dir)).toBe('deny-all');
    expect(readSpy).toHaveBeenCalledTimes(3);

    rmSync(denyFile);
    expect(readDenyState(dir)).toEqual(new Set());
    expect(readSpy).toHaveBeenCalledTimes(3);

    writeFileSync(denyFile, JSON.stringify({ slugs: ['gamma'] }));
    expect(readDenyState(dir)).toEqual(new Set(['gamma']));
    expect(readSpy).toHaveBeenCalledTimes(4);
  });

  it('search 使用预建小写索引（单次查询仅对 query 调用 1 次 toLowerCase），并在 reload 后刷新', () => {
    const file = writeDevContent([
      { slug: 'sys-1', title: 'Systems Latency Guide', summary: 'Caching & Throughput', tags: ['Perf', 'Node'], body: 'b', aiUsePolicy: { readable: true, citable: true } },
      { slug: 'sys-2', title: 'Hidden Note', summary: 'Latency', tags: ['Perf'], body: 'b', aiUsePolicy: { readable: true, citable: false } },
    ]);
    const svc = new KnowledgeService(new Context(), { contentPath: file, watch: false });

    const lowerSpy = vi.spyOn(String.prototype, 'toLowerCase');
    const hits = svc.search('PERF');
    expect(hits.map((h) => h.slug)).toEqual(['sys-1']);
    expect(lowerSpy).toHaveBeenCalledTimes(1);
    lowerSpy.mockRestore();

    writeFileSync(file, JSON.stringify({
      items: [
        { slug: 'sys-1', title: 'Systems Latency Guide', summary: 'Caching', tags: ['Perf'], body: 'b', aiUsePolicy: { readable: true, citable: true } },
        { slug: 'sys-3', title: 'Reloaded Kernel Note', summary: 'Fast index', tags: ['Kernel'], body: 'b', aiUsePolicy: { readable: true, citable: true } },
      ],
    }));
    expect(svc.reload()).toBe(true);
    expect(svc.search('kernel').map((h) => h.slug)).toEqual(['sys-3']);
  });
});
