import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  spawnSync } from 'node:child_process';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { afterAll,
  beforeAll,
  expect,
  it,
  vi } from 'vitest';
import { AppModule } from '../app.module';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { stubPrisma } from '../test-support/kernel-test-harness';

let app: ReturnType<typeof createTestApp> extends Promise<infer T> ? T : never;
let db: PrismaClient;
let dir: string;
let base: string;

const headers = { 'x-admin-token': 'activity-test', 'content-type': 'application/json' };

async function createTestApp() {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaAdapter)
    .useValue(stubPrisma(db))
    .compile();
  const nest = module.createNestApplication({ logger: false });
  await nest.listen(0, '127.0.0.1');
  return nest;
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-activity-'));
  const url = 'file:' + path.join(dir, 'activity.test.db');
  const migrated = spawnSync('pnpm', ['db:migrate'], {
    cwd: path.resolve(__dirname, '../../../..'),
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: url, WALKER_DB_PROVIDER: 'sqlite' },
    shell: process.platform === 'win32',
  });
  if (migrated.status !== 0) throw new Error(migrated.stderr || migrated.stdout);
  db = new PrismaClient({ datasources: { db: { url } } });
  vi.stubEnv('WALKER_ADMIN_TOKEN', 'activity-test');
  vi.stubEnv('AI_ENABLED', 'false');

  app = await createTestApp();
  base = await app.getUrl();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it('无任何活动时返回空页与可读的计数，不造数', async () => {
  const response = await fetch(base + '/ops/activity', { headers });
  expect(response.status).toBe(200);
  const page = (await response.json()) as { events: unknown[]; next: string | null };
  expect(page.events).toEqual([]);
  expect(page.next).toBeNull();

  const counts = await (await fetch(base + '/ops/activity/counts', { headers })).json();
  expect(counts).toMatchObject({ feedbackActionable: 0, answersDegraded: 0, runsFailed: 0 });
  expect([counts.releaseWorkingAhead, null]).toContain(null);
});

it('读者反馈与搜空词按事实时间倒序归并；过时/需补充反馈计入待跟进并回指文章 slug', async () => {
  const baseTs = Date.now();
  const olderFeedback = await db.contentFeedback.create({
    data: {
      id: 'fb-useful-1',
      contentId: 'design-principles',
      signal: 'useful',
      note: null,
      source: 'post-detail',
      createdAt: new Date(baseTs - 3 * 3600_000),
    },
  });
  const newerFeedback = await db.contentFeedback.create({
    data: {
      id: 'fb-outdated-1',
      contentId: 'dora-gear',
      signal: 'outdated',
      note: '某款耳机已停产',
      source: 'post-detail',
      createdAt: new Date(baseTs - 1 * 3600_000),
    },
  });
  await db.searchMiss.create({
    data: {
      id: 'miss-1',
      query: '  本地   部署  ',
      createdAt: new Date(baseTs - 2 * 3600_000),
    },
  });

  const page = (await (await fetch(base + '/ops/activity?kinds=feedback,search', { headers })).json()) as {
    events: Array<{ kind: string; severity: string; ts: string; key: string; title: string; provenance: { kind: string; id: string; ref: string | null } }>;
  };
  const keys = page.events.map((event) => event.key);
  expect(keys).toContain('feedback:' + olderFeedback.id);
  expect(keys).toContain('feedback:' + newerFeedback.id);
  expect(keys).toContain('search:miss-1');

  const fbNew = page.events.find((event) => event.key === 'feedback:' + newerFeedback.id)!;
  const fbOld = page.events.find((event) => event.key === 'feedback:' + olderFeedback.id)!;
  const searchMiss = page.events.find((event) => event.key === 'search:miss-1')!;
  expect(fbNew.severity).toBe('warn');
  expect(fbNew.title).toBe('已过时 · dora-gear：某款耳机已停产');
  expect(fbNew.provenance).toEqual({ kind: 'feedback', id: newerFeedback.id, ref: 'dora-gear' });
  expect(fbOld.severity).toBe('info');
  expect(searchMiss.severity).toBe('warn');
  expect(searchMiss.title).toBe('搜索无结果：「本地 部署」');
  expect(searchMiss.provenance).toEqual({ kind: 'search', id: 'miss-1', ref: '  本地   部署  ' });
  expect(page.events.indexOf(fbNew)).toBeLessThan(page.events.indexOf(searchMiss));
  expect(page.events.indexOf(searchMiss)).toBeLessThan(page.events.indexOf(fbOld));

  const counts = (await (await fetch(base + '/ops/activity/counts', { headers })).json()) as { feedbackActionable: number };
  expect(counts.feedbackActionable).toBe(1);
});

it('7 天内降级 AssistantRun（traceId 为 null）与失败/取消 ConversationAttempt 计入 counts', async () => {
  await db.assistantRun.create({
    data: {
      id: 'ar-degraded-1',
      sessionId: 'sess-1',
      question: '测试问题',
      answer: '规则兜底回答',
      citations: '[]',
      anonIdHash: 'anon-1',
      requestKey: 'req-degraded-1',
      traceId: null,
      aiUsedFlag: false,
      degradeReason: 'timeout',
      tokensIn: 0,
      tokensOut: 0,
    },
  });
  await db.conversation.create({
    data: {
      id: 'conv-act-1',
      anonId: 'anon-1',
      placementKey: 'post-detail',
      scopeSlug: 'design-principles',
      turns: {
        create: [
          {
            id: 'turn-act-1',
            seq: 1,
            requestKey: 'req-turn-1',
            attempts: {
              create: [
                { id: 'att-fail-1', agentRevisionId: 'rev-1', state: 'failed' },
                { id: 'att-cancel-1', agentRevisionId: 'rev-1', state: 'cancelled' },
              ],
            },
          },
        ],
      },
    },
  });

  const counts = (await (await fetch(base + '/ops/activity/counts', { headers })).json()) as {
    answersDegraded: number;
    runsFailed: number;
  };
  expect(counts.answersDegraded).toBe(1);
  expect(counts.runsFailed).toBe(2);
});

it('参数非法一律 400，不静默兜默认值', async () => {
  expect((await fetch(base + '/ops/activity?kinds=unknown', { headers })).status).toBe(400);
  expect((await fetch(base + '/ops/activity?kinds=admin', { headers })).status).toBe(400);
  expect((await fetch(base + '/ops/activity?kinds=reminder', { headers })).status).toBe(400);
  expect((await fetch(base + '/ops/activity?limit=0', { headers })).status).toBe(400);
  expect((await fetch(base + '/ops/activity?limit=51', { headers })).status).toBe(400);
  expect((await fetch(base + '/ops/activity?before=not-a-date', { headers })).status).toBe(400);
  expect((await fetch(base + '/ops/activity?kinds=feedback,feedback', { headers })).status).toBe(200);
});

it('管理鉴权之内：无 token 401', async () => {
  expect((await fetch(base + '/ops/activity')).status).toBe(401);
  expect((await fetch(base + '/ops/activity/counts')).status).toBe(401);
});
