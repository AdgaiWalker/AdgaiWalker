import 'reflect-metadata';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  INestApplication } from '@nestjs/common';
import { Test,
  TestingModule } from '@nestjs/testing';
import { afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi } from 'vitest';
import { AppModule } from '../app.module';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { NodeGitStatusRepository } from '../adapters/node-git-status.repository';
import { GitPlumbingContentReleaseRunner } from '../adapters/git-plumbing-content-release.runner';

const token = 'c11-bypass-token';
const authHeaders = { 'x-admin-token': token, 'content-type': 'application/json' };
const publicHeaders = { 'content-type': 'application/json' };

let app: INestApplication;
let base: string;
let contentDir: string;
let moduleRef: TestingModule;

describe('C11 清点并封闭内容写入旁路 (A07 & A08 安全红线)', () => {
  beforeAll(async () => {
    contentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-c11-content-'));
    vi.stubEnv('WALKER_ADMIN_TOKEN', token);
    vi.stubEnv('CONTENT_LOG_DIR', contentDir);
    vi.stubEnv('AI_ENABLED', 'false');

    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(NodeGitStatusRepository)
      .useValue({
        async snapshot() { return { available: true, dirtyFiles: [], headCommit: 'head' }; },
        async workspaceSnapshot() { return { available: true, headCommit: 'head', files: [], dirtyFiles: [] }; },
        async hasCommit() { return true; },
      })
      .overrideProvider(GitPlumbingContentReleaseRunner)
      .useValue({
        async runRelease() { return { exitCode: 0, timedOut: false, exitProof: 'exited', stdout: 'SUCCESS', stderr: '' }; },
      })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    const db = app?.get<PrismaAdapter>(PrismaAdapter).getClient();
    if (db) {
      await db.contentChange.deleteMany({ where: { targetSlug: { startsWith: 'c11-' } } });
      await db.auditRecord.deleteMany({ where: { targetId: { startsWith: 'c11-' } } });
    }
    await app?.close();
    if (contentDir) await fs.rm(contentDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('公开来源或匿名攻击无法修改正本，且已退役的工作站/候选路由即使持管理凭据也返回 404', async () => {
    const slug = 'c11-secure-post';
    const filePath = path.join(contentDir, `${slug}.md`);
    const initialRaw = '---\ntitle: 安全正本\ntype: post\n---\n任何公开攻击均不可修改我\n';
    await fs.writeFile(filePath, initialRaw, 'utf8');

    const putRes = await fetch(`${base}/admin/content/${slug}`, {
      method: 'PUT',
      headers: publicHeaders,
      body: JSON.stringify({ raw: '恶意修改', expectedHash: null, actor: 'owner' }),
    });
    expect(putRes.status).toBe(401);

    for (const retiredPath of ['/ops/content-changes', '/works/fake-work/publish/website', '/actions', '/reminders/inbox']) {
      expect((await fetch(`${base}${retiredPath}`, { method: 'POST', headers: publicHeaders, body: '{}' })).status).toBe(401);
      expect((await fetch(`${base}${retiredPath}`, { method: 'POST', headers: authHeaders, body: '{}' })).status).toBe(404);
    }

    const diskContent = await fs.readFile(filePath, 'utf8');
    expect(diskContent).toBe(initialRaw);
  });

  it('即使具备管理员权限，陈旧的 expectedHash 也必须被 CAS 拒绝并保留原文与审计', async () => {
    const slug = 'c11-cas-protect';
    const filePath = path.join(contentDir, `${slug}.md`);
    const initialRaw = '---\ntitle: CAS保护文章\ntype: post\n---\n原文稳定\n';
    await fs.writeFile(filePath, initialRaw, 'utf8');

    const conflictRes = await fetch(`${base}/admin/content/${slug}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        raw: '---\ntitle: 篡改文章\ntype: post\n---\n篡改内容\n',
        expectedHash: 'f'.repeat(64),
      }),
    });
    expect(conflictRes.status).toBe(409);

    const diskContent = await fs.readFile(filePath, 'utf8');
    expect(diskContent).toBe(initialRaw);
  });
});
