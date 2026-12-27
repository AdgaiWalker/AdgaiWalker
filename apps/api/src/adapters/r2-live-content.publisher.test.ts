import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FsMediaStorageConfig } from './fs-media-storage-config';
import { syncFromRemote } from './git-content-plumbing';
import { buildLiveSnapshotFromCommit, R2LiveContentPublisher } from './r2-live-content.publisher';
import { createSignedPutObjectRequest } from './s3-sigv4';

const tempDirs: string[] = [];

function makeTempGitRepo(): { repoRoot: string; commitSha: string; git: (args: string[]) => string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-live-r2-'));
  tempDirs.push(dir);
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'user.email', 'test@example.com']);

  fs.mkdirSync(path.join(dir, 'content/log/en'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'content/log/hello-live.md'),
    [
      '---',
      'title: "你好实时发布"',
      'date: 2026-12-14',
      'updated: 2026-12-14',
      'type: knowledge',
      'form: note',
      'domain: thinking',
      'intent: clarify',
      'valueMode: insight',
      'summary: "实时发布摘要"',
      'visibility: public',
      'aiUsePolicy:',
      '  level: AI-2',
      '  readable: true',
      '  citable: true',
      '---',
      '',
      '正文内容支持中文 UTF-8 与视频。',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'content/log/secret-draft.md'),
    '---\ntitle: "私密草稿"\nvisibility: private\n---\n不应泄露\n',
  );
  fs.writeFileSync(
    path.join(dir, 'content/log/en/hello-live.md'),
    '---\ntitle: "Hello Live"\nsummary: "Live summary"\nupdated: 2026-12-14\nsourceHash: abc\n---\nEnglish body\n',
  );
  git(['add', '.']);
  git(['commit', '-m', 'init content']);
  const commitSha = git(['rev-parse', 'HEAD']);

  // 工作区未提交草稿：绝不应出现在 buildLiveSnapshotFromCommit 中
  fs.writeFileSync(
    path.join(dir, 'content/log/uncommitted-draft.md'),
    '---\ntitle: "未提交草稿"\nvisibility: public\n---\n不应泄露\n',
  );
  return { repoRoot: dir, commitSha, git };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('R2LiveContentPublisher, SigV4 PUT & Git Branch Invariants', () => {
  it('signs PUT Object request with content sha256 and cache-control', async () => {
    const req = await createSignedPutObjectRequest(
      {
        endpoint: 'https://acc.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'walker-media',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
      },
      {
        key: 'live/meta.json',
        body: '{"ok":true}',
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'no-store, max-age=0',
        now: new Date('2026-12-14T00:00:00.000Z'),
      },
    );
    expect(req.url).toBe('https://acc.r2.cloudflarestorage.com/walker-media/live/meta.json');
    expect(req.headers['Cache-Control']).toBe('no-store, max-age=0');
    expect(req.headers.Authorization).toContain('SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date');
  });

  it('builds live snapshot strictly from committed Git tree, excluding private, denied, and uncommitted drafts', async () => {
    const { repoRoot, commitSha } = makeTempGitRepo();
    const bundle = await buildLiveSnapshotFromCommit({
      repoRoot,
      commitSha,
      deniedSlugs: new Set(['denied-post']),
    });

    expect(bundle.revision).toBe(commitSha);
    expect(bundle.recentCommits).toContain(commitSha);
    expect(bundle.index.items.map((i) => i.slug)).toEqual(['hello-live']);
    expect(bundle.bodies.bodies['hello-live']).toContain('正文内容支持中文 UTF-8 与视频。');
    expect(bundle.bodies.bodies['secret-draft']).toBeUndefined();
    expect(bundle.bodies.bodies['uncommitted-draft']).toBeUndefined();
    expect(bundle.translations.en.items.map((t) => t.slug)).toEqual(['hello-live']);
    expect(bundle.meta.revision).toBe(commitSha);
  });

  it('uploads data BEFORE atomic live/meta.json pointer and skips unchanged bodies/i18n on title-only edits', async () => {
    const { repoRoot, commitSha, git } = makeTempGitRepo();
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-cfg-'));
    tempDirs.push(cfgDir);
    const cfgStore = new FsMediaStorageConfig(cfgDir);
    cfgStore.write({
      endpoint: 'https://acc.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'walker-media',
      publicBaseUrl: 'https://media.iwalk.pro',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
    });

    const uploadOrder: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      uploadOrder.push(String(url));
      return new Response('', { status: 200 });
    });

    const publisher = new R2LiveContentPublisher(cfgStore);
    const res1 = await publisher.publishFromCommit(commitSha, repoRoot);

    expect(res1.ok).toBe(true);
    expect(res1.itemCount).toBe(1);
    expect(uploadOrder).toHaveLength(4);
    expect(uploadOrder[uploadOrder.length - 1]).toContain('/live/meta.json');

    // 仅改标题（正文与英文译文均未变）：必须跳过 bodies 与 en 上传，仅传 index + meta
    const edited = fs.readFileSync(path.join(repoRoot, 'content/log/hello-live.md'), 'utf8').replace('你好实时发布', '改后的标题');
    fs.writeFileSync(path.join(repoRoot, 'content/log/hello-live.md'), edited);
    git(['add', 'content/log/hello-live.md']);
    git(['commit', '-m', 'title only edit']);
    const commit2 = git(['rev-parse', 'HEAD']);

    uploadOrder.length = 0;
    const res2 = await publisher.publishFromCommit(commit2, repoRoot);
    expect(res2.ok).toBe(true);
    expect(res2.skippedKeys).toContain('live/content-bodies.json');
    expect(res2.skippedKeys).toContain('live/content-i18n-en.json');
    expect(uploadOrder).toHaveLength(2);
    expect(uploadOrder[0]).toContain('/live/content-index.json');
    expect(uploadOrder[1]).toContain('/live/meta.json');
  });

  it('fails closed (0 R2 PUTs) when deny.json is corrupt (deny-all)', async () => {
    const { repoRoot, commitSha } = makeTempGitRepo();
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-cfg-deny-'));
    tempDirs.push(cfgDir);
    const cfgStore = new FsMediaStorageConfig(cfgDir);
    cfgStore.write({
      endpoint: 'https://acc.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'walker-media',
      publicBaseUrl: 'https://media.iwalk.pro',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const fakeSnapshots = { readDeniedSlugs: async () => 'deny-all' as const };
    const publisher = new R2LiveContentPublisher(cfgStore, fakeSnapshots as never);
    const res = await publisher.publishFromCommit(commitSha, repoRoot);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('public-deny-list-corrupt');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('counterexample fix: syncFromRemote refuses to reset HEAD when checked out on a non-main feature branch', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-bare-'));
    tempDirs.push(bare);
    execFileSync('git', ['init', '--bare', '-b', 'main'], { cwd: bare });

    const { repoRoot, git } = makeTempGitRepo();
    git(['remote', 'add', 'origin', bare]);
    git(['push', '-u', 'origin', 'main']);

    // 切到功能分支并新增一个代码提交
    git(['checkout', '-b', 'feat/work']);
    fs.writeFileSync(path.join(repoRoot, 'feature.txt'), 'wip\n');
    git(['add', 'feature.txt']);
    git(['commit', '-m', 'feat wip']);
    const featHeadBefore = git(['rev-parse', 'HEAD']);

    const syncRes = await syncFromRemote({ repoRoot, remote: 'origin', branch: 'main' });
    expect(syncRes.ok).toBe(false);
    expect(syncRes.message).toContain('非主分支');
    expect(git(['symbolic-ref', '--short', 'HEAD'])).toBe('feat/work');
    expect(git(['rev-parse', 'HEAD'])).toBe(featHeadBefore);
  });
});
