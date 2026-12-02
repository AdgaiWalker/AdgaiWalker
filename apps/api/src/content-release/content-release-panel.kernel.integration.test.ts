import 'reflect-metadata';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  StubReleaseRunner,
  buildTestPostRaw,
  createStubGitStatus,
  setupContentReleaseHarness,
} from './content-release.test-harness';

const token = 'c20-panel-token';
const runner = new StubReleaseRunner();
runner.immediateResult = { exitCode: 0, timedOut: false, exitProof: 'exited', stdout: 'SUCCESS', stderr: '' };

let ctx: Awaited<ReturnType<typeof setupContentReleaseHarness>>;

describe('C20 接通发布清单和版本状态界面（Kernel 集成测试）', () => {
  beforeAll(async () => {
    ctx = await setupContentReleaseHarness({
      prefix: 'walker-c20-',
      adminToken: token,
      git: createStubGitStatus({ dirtyFiles: ['c20-post.md'], headCommit: 'commit-c20-head-12345' }),
      runner,
      http: true,
    });
    await fs.writeFile(
      path.join(ctx.contentDir, 'c20-post.md'),
      buildTestPostRaw({ title: 'C20 发布面板文章', summary: 'C20 验收测试', body: '# C20 正文内容\n' }),
      'utf8',
    );
  });

  afterAll(async () => {
    const db = ctx?.db();
    if (db) {
      await db.auditRecord.deleteMany({ where: { targetId: { startsWith: 'c20-' } } });
      await db.contentRelease.deleteMany({ where: { targetSlug: { startsWith: 'c20-' } } });
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c20-' } } });
    }
    await ctx?.cleanup();
  });

  it('GET /admin/content/release/:slug/version 返回编辑/网页/问答三版本状态', async () => {
    const res = await fetch(`${ctx.baseUrl}/admin/content/release/c20-post/version`, { headers: { 'x-admin-token': token } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.workingHash).toMatch(/^[a-f0-9]{64}$/);
    expect(body.currentPublicHash).toMatch(/^[a-f0-9]{64}$/);
    expect(body.currentPublicHash).not.toBe(body.workingHash);
    expect(body).toHaveProperty('publishedHash');
    expect(body).toHaveProperty('indexedHash');
  });

  it('POST /admin/content/release/preflight 返回稳定清单 manifest 及提交文件范围', async () => {
    const res = await fetch(`${ctx.baseUrl}/admin/content/release/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ slug: 'c20-post' }),
    });
    expect([200, 201]).toContain(res.status);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.manifest.targetSlug).toBe('c20-post');
    expect(body.manifest.headCommit).toBe('commit-c20-head-12345');
    expect(body.manifest.items[0].path).toBe('content/log/c20-post.md');
  });

  it('POST /admin/content/release/prepare 生成独立发布批准并返回 PREPARED 记录', async () => {
    const res = await fetch(`${ctx.baseUrl}/admin/content/release/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ slug: 'c20-post', versionNote: 'C20 测试发布' }),
    });
    expect(res.status).toBe(201);
    const release = await res.json();
    expect(release.id).toMatch(/^rel_/);
    expect(release.target.slug).toBe('c20-post');
    expect(release.stage).toBe('PREPARED');
    expect(release.publishApproval.binding.action).toBe('publish-website');

    const latestRes = await fetch(`${ctx.baseUrl}/admin/content/release/target/c20-post/latest`, { headers: { 'x-admin-token': token } });
    expect(latestRes.status).toBe(200);
    expect((await latestRes.json())).toMatchObject({ id: release.id, stage: 'PREPARED' });

    const detailRes = await fetch(`${ctx.baseUrl}/admin/content/release/record/${release.id}`, { headers: { 'x-admin-token': token } });
    expect(detailRes.status).toBe(200);
    expect((await detailRes.json()).id).toBe(release.id);
  });

  it('POST /admin/content/release 缺少发布单时拒绝且不派发脚本', async () => {
    const before = runner.calls;
    const res = await fetch(`${ctx.baseUrl}/admin/content/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ slug: 'c20-post' }),
    });
    expect(res.status).toBe(400);
    expect(runner.calls).toBe(before);
  });

  it('准备发布时显式填写无效授权编号必须拒绝', async () => {
    const res = await fetch(`${ctx.baseUrl}/admin/content/release/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ slug: 'c20-post', grantId: 'missing-l2-grant', versionNote: 'C20 测试发布' }),
    });
    expect(res.status).toBe(403);
  });

  it('POST /admin/content/release 携带 releaseId 触发上线', async () => {
    const prep = await (await fetch(`${ctx.baseUrl}/admin/content/release/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ slug: 'c20-post', requestKey: `c20-prep-${Date.now()}`, versionNote: 'C20 测试发布' }),
    })).json();

    const triggerRes = await fetch(`${ctx.baseUrl}/admin/content/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ slug: 'c20-post', releaseId: prep.id }),
    });
    expect(triggerRes.status).toBe(201);
    const trigger = await triggerRes.json();
    expect(trigger.runId).toBeDefined();
    expect(['RUNNING', 'SUCCESS']).toContain(trigger.status);
  });
});
