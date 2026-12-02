import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PUBLIC_SUMMARY_PLACEHOLDER } from '@walker/shared';
import type { NodeGitStatusRepository, WorkspaceGitStatus } from '../adapters/node-git-status.repository';
import {
  StubReleaseRunner,
  buildTestPostRaw,
  setupContentReleaseHarness,
} from './content-release.test-harness';

const token = 'c12-preflight-token';
const authHeaders = { 'x-admin-token': token, 'content-type': 'application/json' };

const fakeGitStatus: WorkspaceGitStatus = {
  available: true,
  headCommit: 'c12head0123456789abcdef0123456789abcdef',
  files: [],
  dirtyFiles: [],
};

const mockGitPort = {
  snapshot: async () => ({
    available: fakeGitStatus.available,
    dirtyFiles: fakeGitStatus.dirtyFiles.map((f) => path.basename(f)),
    headCommit: fakeGitStatus.headCommit,
  }),
  workspaceSnapshot: async () => ({ ...fakeGitStatus }),
} as unknown as NodeGitStatusRepository;

const VALID_POST_A = buildTestPostRaw({ title: '文章A', summary: '文章A摘要', body: '# 正文A\n' });
let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

describe('C12 实际发布范围预检与 manifest 生成', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c12-',
      adminToken: token,
      withAppModule: true,
      http: true,
      git: mockGitPort,
      runner: new StubReleaseRunner(),
    });
    await fs.writeFile(path.join(ctx.contentDir, 'post-a.md'), VALID_POST_A, 'utf8');
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  beforeEach(() => {
    fakeGitStatus.available = true;
    fakeGitStatus.files = [];
    fakeGitStatus.dirtyFiles = [];
  });

  it('多草稿并存时（post-b 脏），单篇发布 post-a 不再被阻断且清单只包含 post-a', async () => {
    fakeGitStatus.files = [
      { path: 'content/log/post-a.md', staged: false, dirty: true, statusCode: ' M' },
      { path: 'content/log/post-b.md', staged: false, dirty: true, statusCode: ' M' },
    ];
    fakeGitStatus.dirtyFiles = ['content/log/post-a.md', 'content/log/post-b.md'];

    const preflight = await ctx.service.preflight('post-a');
    expect(preflight.ok).toBe(true);
    expect(preflight.scopeConflict).toBeNull();
    expect(preflight.manifest?.items.map((item) => item.path)).toEqual(['content/log/post-a.md']);
  });

  it('无关代码改动或 support-config 脏状态不再阻断无工作树单篇发布', async () => {
    fakeGitStatus.files = [
      { path: 'content/log/post-a.md', staged: false, dirty: true, statusCode: ' M' },
      { path: 'apps/api/src/main.ts', staged: false, dirty: true, statusCode: ' M' },
      { path: 'content/support-config.json', staged: false, dirty: true, statusCode: ' M' },
    ];
    fakeGitStatus.dirtyFiles = ['content/log/post-a.md', 'apps/api/src/main.ts', 'content/support-config.json'];

    const preflight = await ctx.service.preflight('post-a');
    expect(preflight.ok).toBe(true);
    expect(preflight.scopeConflict).toBeNull();
    expect(preflight.manifest?.items.map((item) => item.path)).toEqual(['content/log/post-a.md']);
  });

  it('Git 不可用时返回 git-unavailable 阻断预检与发布', async () => {
    fakeGitStatus.available = false;

    const preflight = await ctx.service.preflight('post-a');
    expect(preflight.ok).toBe(false);
    expect(preflight.scopeConflict?.reason).toBe('git-unavailable');

    await expect(ctx.service.release({ slug: 'post-a', releaseId: 'unused' })).rejects.toMatchObject({
      response: { code: 'scope-conflict' },
    });
  });

  it('apps/web/src/generated/ 下的内容投影不被误判为代码脏状态', async () => {
    fakeGitStatus.files = [
      { path: 'content/log/post-a.md', staged: false, dirty: true, statusCode: ' M' },
      { path: 'apps/web/src/generated/article-versions.json', staged: false, dirty: true, statusCode: ' M' },
    ];
    fakeGitStatus.dirtyFiles = ['content/log/post-a.md', 'apps/web/src/generated/article-versions.json'];

    const preflight = await ctx.service.preflight('post-a');
    expect(preflight.ok).toBe(true);
    expect(preflight.scopeConflict).toBeNull();
  });

  it('工作区无范围冲突且字段齐全时，生成结构化 manifest，hash 稳定可见', async () => {
    fakeGitStatus.files = [{ path: 'content/log/post-a.md', staged: false, dirty: true, statusCode: ' M' }];
    fakeGitStatus.dirtyFiles = ['content/log/post-a.md'];

    const preflight1 = await ctx.service.preflight('post-a');
    expect(preflight1.ok).toBe(true);
    expect(preflight1.missing).toEqual([]);
    expect(preflight1.scopeConflict).toBeNull();

    const manifest = preflight1.manifest!;
    expect(manifest.targetSlug).toBe('post-a');
    expect(manifest.headCommit).toBe(fakeGitStatus.headCommit);
    expect(manifest.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.targetHash).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.items[0]?.path).toBe('content/log/post-a.md');

    const preflight2 = await ctx.service.preflight('post-a');
    expect(preflight2.manifest?.manifestHash).toBe(manifest.manifestHash);
    expect(preflight2.manifest?.targetHash).toBe(manifest.targetHash);
  });

  it('HTTP POST /admin/content/release/preflight 端点返回完整预检与 manifest 视图', async () => {
    fakeGitStatus.files = [{ path: 'content/log/post-a.md', staged: false, dirty: true, statusCode: ' M' }];
    fakeGitStatus.dirtyFiles = ['content/log/post-a.md'];

    const res = await fetch(`${ctx.baseUrl}/admin/content/release/preflight`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ slug: 'post-a' }),
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as { ok: boolean; manifest: { manifestHash: string } };
    expect(data.ok).toBe(true);
    expect(data.manifest.manifestHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('公开文章出现占位摘要或与既有公开文章 summary 撞车时，preflight 显式阻断 publish-contract-invalid', async () => {
    await fs.writeFile(
      path.join(ctx.contentDir, 'post-dup.md'),
      VALID_POST_A.replace('title: 文章A', 'title: 重复摘要文章').replace('summary: 文章A摘要', `summary: ${PUBLIC_SUMMARY_PLACEHOLDER}`),
      'utf8',
    );
    const placeholderCheck = await ctx.service.preflight('post-dup');
    expect(placeholderCheck.ok).toBe(false);
    expect(placeholderCheck.scopeConflict?.reason).toBe('publish-contract-invalid');

    await fs.writeFile(
      path.join(ctx.contentDir, 'post-dup.md'),
      VALID_POST_A.replace('title: 文章A', 'title: 重复摘要文章'),
      'utf8',
    );
    const dupCheck = await ctx.service.preflight('post-dup');
    expect(dupCheck.ok).toBe(false);
    expect(dupCheck.scopeConflict?.reason).toBe('publish-contract-invalid');
    expect(dupCheck.scopeConflict?.message).toContain('post-a');
    await fs.rm(path.join(ctx.contentDir, 'post-dup.md'), { force: true });
  });
});
