import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FsMediaStorageConfig } from './fs-media-storage-config';
import { buildLiveSnapshotFromCommit, R2LiveContentPublisher } from './r2-live-content.publisher';
import { createSignedPutObjectRequest } from './s3-sigv4';

const tempDirs: string[] = [];

function makeTempGitRepo(): { repoRoot: string; commitSha: string } {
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
  return { repoRoot: dir, commitSha };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('R2LiveContentPublisher & SigV4 PUT', () => {
  it('signs PUT Object request with content sha256 and cache-control', () => {
    const req = createSignedPutObjectRequest(
      {
        endpoint: 'https://acc.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'walker-media',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
      },
      {
        key: 'live/content-index.json',
        body: '{"ok":true}',
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'no-store, max-age=0',
        now: new Date('2026-12-14T00:00:00.000Z'),
      },
    );
    expect(req.url).toBe('https://acc.r2.cloudflarestorage.com/walker-media/live/content-index.json');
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
    expect(bundle.index.items.map((i) => i.slug)).toEqual(['hello-live']);
    expect(bundle.bodies.bodies['hello-live']).toContain('正文内容支持中文 UTF-8 与视频。');
    expect(bundle.bodies.bodies['secret-draft']).toBeUndefined();
    expect(bundle.bodies.bodies['uncommitted-draft']).toBeUndefined();
    expect(bundle.translations.en.items.map((t) => t.slug)).toEqual(['hello-live']);
    expect(bundle.manifest.gitCommit).toBe(commitSha);
  });

  it('uploads bodies/manifest/i18n BEFORE index.json for atomic reader consistency', async () => {
    const { repoRoot, commitSha } = makeTempGitRepo();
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
    const res = await publisher.publishFromCommit(commitSha, repoRoot);

    expect(res.ok).toBe(true);
    expect(res.itemCount).toBe(1);
    expect(uploadOrder).toHaveLength(4);
    expect(uploadOrder[uploadOrder.length - 1]).toContain('/live/content-index.json');
  });
});
