import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AnalyticsRawResponse } from '@walker/shared/ops';
import { AppModule } from '../app.module';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { hashAnonId } from '../auth/anon-cookie';
import { stubPrisma } from '../test-support/kernel-test-harness';

let app: ReturnType<typeof createTestApp> extends Promise<infer T> ? T : never;
let db: PrismaClient;
let dir: string;
let base: string;

const ADMIN_TOKEN = 'analytics-raw-test-token';
const adminHeaders = { 'x-admin-token': ADMIN_TOKEN };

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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-analytics-raw-'));
  const url = 'file:' + path.join(dir, 'analytics-raw.test.db');
  const migrated = spawnSync('pnpm', ['db:migrate'], {
    cwd: path.resolve(__dirname, '../../../..'),
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: url, WALKER_DB_PROVIDER: 'sqlite' },
    shell: process.platform === 'win32',
  });
  if (migrated.status !== 0) throw new Error(migrated.stderr || migrated.stdout);
  db = new PrismaClient({ datasources: { db: { url } } });
  vi.stubEnv('WALKER_ADMIN_TOKEN', ADMIN_TOKEN);
  vi.stubEnv('AI_ENABLED', 'false');
  vi.stubEnv('WALKER_ANON_COOKIE_SECURE', '0');

  app = await createTestApp();
  base = await app.getUrl();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it('enforces AdminTokenMiddleware fail-closed (401 without/wrong token) and records AdminRequestLog', async () => {
  const noAuth = await fetch(`${base}/ops/analytics/raw`);
  expect(noAuth.status).toBe(401);
  expect(await noAuth.json()).toMatchObject({ code: 'admin-auth-required' });

  const badAuth = await fetch(`${base}/ops/analytics/raw`, {
    headers: { 'x-admin-token': 'wrong-token' },
  });
  expect(badAuth.status).toBe(401);

  const okRes = await fetch(`${base}/ops/analytics/raw`, { headers: adminHeaders });
  expect(okRes.status).toBe(200);
  const body = (await okRes.json()) as AnalyticsRawResponse;
  expect(body.meta.counts).toMatchObject({
    journeyEvents: 0,
    journeyEventsDebugExcluded: 0,
    intakeEvents: 0,
    assistantRuns: 0,
    clues: 0,
    searchMisses: 0,
    feedbacks: 0,
    likes: 0,
  });

  // AdminRequestLogMiddleware writes async update on response finish; wait briefly
  await new Promise((r) => setTimeout(r, 50));
  const logs = await db.adminRequestLog.findMany({
    where: { path: '/ops/analytics/raw' },
  });
  expect(logs.length).toBeGreaterThanOrEqual(1);
  expect(logs[0].statusCode).toBe(200);
});

it('rejects invalid query params with 400 validationError', async () => {
  const badQueries = [
    'days=0',
    'days=91',
    'days=14.5',
    'days=abc',
    'days=',
    'from=not-a-date',
    'to=12345',
    'from=2026-12-10T00:00:00Z&to=2026-12-01T00:00:00Z',
    'from=2026-01-01T00:00:00Z&to=2026-06-01T00:00:00Z',
    'days=7&from=2026-12-01T00:00:00Z',
    'includeDebug=maybe',
  ];
  for (const qs of badQueries) {
    const res = await fetch(`${base}/ops/analytics/raw?${qs}`, { headers: adminHeaders });
    expect(res.status, `expected 400 for ?${qs}`).toBe(400);
    const err = (await res.json()) as { code: string; message: string };
    expect(err.code).toBe('validation-error');
  }
});

it('ingests journey events idempotently via POST /journey-events (AI_ENABLED=false), filters bots, enforces SameOrigin, and exports raw tables with Clue.anonId hashed', async () => {
  // SameOrigin rejects cross-origin POST
  const csrfRes = await fetch(`${base}/journey-events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
    },
    body: JSON.stringify({
      visitId: 'visit_csrf_0001',
      events: [
        {
          eventId: 'evt-csrf-1',
          type: 'nav',
          clientTs: Date.now(),
          path: '/',
          props: { path: '/', fromPath: null },
        },
      ],
    }),
  });
  expect(csrfRes.status).toBe(403);

  // Bot UA filtered without DB write
  const botRes = await fetch(`${base}/journey-events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'curl/8.4.0',
    },
    body: JSON.stringify({
      visitId: 'visit_bot_0001',
      events: [
        {
          eventId: 'evt-bot-1',
          type: 'nav',
          clientTs: Date.now(),
          path: '/',
          props: { path: '/', fromPath: null },
        },
      ],
    }),
  });
  expect(botRes.status).toBe(202);
  expect(await botRes.json()).toEqual({
    recorded: 0,
    duplicates: 0,
    dropped: 1,
    botFiltered: true,
  });

  // Normal ingestion + idempotency
  const firstBatch = await fetch(`${base}/journey-events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    },
    body: JSON.stringify({
      visitId: 'visit_live_0001',
      events: [
        {
          eventId: 'evt-live-1',
          type: 'perf',
          clientTs: Date.now() - 2000,
          path: '/',
          props: { viewport: 'desktop', lcpMs: 900, inAppBrowser: 'none' },
        },
        {
          eventId: 'evt-live-2',
          type: 'nav',
          clientTs: Date.now() - 1000,
          path: '/tools',
          props: { path: '/tools', fromPath: '/' },
        },
      ],
    }),
  });
  expect(firstBatch.status).toBe(202);
  expect(await firstBatch.json()).toEqual({ recorded: 2, duplicates: 0 });

  const cookie = firstBatch.headers.get('set-cookie')?.split(';')[0] ?? '';
  expect(cookie).toContain('walker-anon=');

  // Re-send 1 duplicate + 1 new
  const secondBatch = await fetch(`${base}/journey-events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      cookie,
    },
    body: JSON.stringify({
      visitId: 'visit_live_0001',
      events: [
        {
          eventId: 'evt-live-2',
          type: 'nav',
          clientTs: Date.now() - 1000,
          path: '/tools',
          props: { path: '/tools', fromPath: '/' },
        },
        {
          eventId: 'evt-live-3',
          type: 'act',
          clientTs: Date.now(),
          path: '/tools',
          props: { action: 'ask_focus', surface: 'tools' },
        },
      ],
    }),
  });
  expect(secondBatch.status).toBe(202);
  expect(await secondBatch.json()).toEqual({ recorded: 1, duplicates: 1 });

  // Debug event (from curl/Headless with debug: true)
  const debugBatch = await fetch(`${base}/journey-events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'HeadlessChrome/130.0',
    },
    body: JSON.stringify({
      visitId: 'visit_debug_0001',
      debug: true,
      events: [
        {
          eventId: 'evt-debug-1',
          type: 'vis',
          clientTs: Date.now(),
          path: '/',
          props: { state: 'hidden', reason: 'pagehide' },
        },
      ],
    }),
  });
  expect(debugBatch.status).toBe(202);
  expect(await debugBatch.json()).toEqual({ recorded: 1, duplicates: 0 });

  // Verify ConversationLogResource registered the 4 persisted journey events
  const eventResources = await db.conversationLogResource.findMany({
    where: { resourceType: 'event' },
  });
  expect(eventResources.length).toBeGreaterThanOrEqual(4);

  // Seed remaining 6 tables + 1 out-of-window row
  const now = new Date();
  const oldDate = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1_000);
  const rawClueAnon = 'raw-secret-visitor-cookie-token-1234567890';

  await db.featureEvent.createMany({
    data: [
      {
        id: 'fe-intake-in',
        at: now,
        featureKey: 'match.intake',
        event: 'success',
        actorType: 'guest',
        props: { visitId: 'visit_live_0001', bucketId: 'b1' },
      },
      {
        id: 'fe-intake-old',
        at: oldDate,
        featureKey: 'match.intake',
        event: 'attempt',
        actorType: 'guest',
      },
    ],
  });

  await db.assistantRun.createMany({
    data: [
      {
        id: 'ar-in-1',
        sessionId: 'sess-1',
        question: 'Q1',
        answer: 'A1',
        citations: JSON.stringify([{ slug: 'design-principles', title: 'Design' }]),
        aiUsedFlag: true,
        elapsedMs: 320,
        source: 'assistant-stream',
        tokensIn: 100,
        tokensOut: 50,
        anonIdHash: 'anon-hash-1',
        requestKey: 'rk-1',
        createdAt: now,
      },
      {
        id: 'ar-in-bad-cit',
        sessionId: 'sess-2',
        question: 'Q2',
        answer: 'A2',
        citations: 'not-valid-json',
        aiUsedFlag: false,
        elapsedMs: 10,
        source: 'assistant-panel',
        anonIdHash: 'anon-hash-2',
        requestKey: 'rk-2',
        createdAt: now,
      },
      {
        id: 'ar-old',
        sessionId: 'sess-old',
        question: 'Q-old',
        answer: 'A-old',
        citations: '[]',
        aiUsedFlag: true,
        elapsedMs: 100,
        anonIdHash: 'anon-hash-3',
        requestKey: 'rk-old',
        createdAt: oldDate,
      },
    ],
  });

  await db.clue.createMany({
    data: [
      { id: 'clue-in', body: 'Need help', source: 'tools-visitor', anonId: rawClueAnon, createdAt: now },
      { id: 'clue-old', body: 'Old clue', source: 'tools-visitor', anonId: rawClueAnon, createdAt: oldDate },
    ],
  });

  await db.searchMiss.createMany({
    data: [
      { id: 'sm-in', query: 'docker', createdAt: now },
      { id: 'sm-old', query: 'ancient', createdAt: oldDate },
    ],
  });

  await db.contentFeedback.createMany({
    data: [
      { id: 'fb-in', contentId: 'design-principles', signal: 'useful', createdAt: now },
      { id: 'fb-old', contentId: 'design-principles', signal: 'outdated', createdAt: oldDate },
    ],
  });

  await db.likeCounter.create({
    data: { path: '/posts/design-principles', count: 7 },
  });

  // Export default (14 days, includeDebug=false)
  const rawRes = await fetch(`${base}/ops/analytics/raw`, { headers: adminHeaders });
  expect(rawRes.status).toBe(200);
  const raw = (await rawRes.json()) as AnalyticsRawResponse;
  const serialized = JSON.stringify(raw);

  // Never leak raw Clue.anonId
  expect(serialized).not.toContain(rawClueAnon);
  expect(raw.clues).toHaveLength(1);
  expect(raw.clues[0].anonIdHash).toBe(hashAnonId(rawClueAnon));

  // Verify debug exclusion & exact counts identity
  expect(raw.meta.includeDebug).toBe(false);
  expect(raw.meta.window.days).toBe(14);
  expect(raw.meta.counts).toEqual({
    journeyEvents: 3,
    journeyEventsDebugExcluded: 1,
    intakeEvents: 1,
    assistantRuns: 2,
    clues: 1,
    searchMisses: 1,
    feedbacks: 1,
    likes: 1,
  });
  expect(raw.journeyEvents).toHaveLength(raw.meta.counts.journeyEvents);
  expect(raw.intakeEvents).toHaveLength(raw.meta.counts.intakeEvents);
  expect(raw.assistantRuns).toHaveLength(raw.meta.counts.assistantRuns);
  expect(raw.clues).toHaveLength(raw.meta.counts.clues);
  expect(raw.searchMisses).toHaveLength(raw.meta.counts.searchMisses);
  expect(raw.feedbacks).toHaveLength(raw.meta.counts.feedbacks);
  expect(raw.likes).toHaveLength(raw.meta.counts.likes);

  expect(raw.assistantRuns[0].citations).toEqual([{ slug: 'design-principles', title: 'Design' }]);
  expect(raw.assistantRuns[1].citations).toEqual([]);

  // Export with includeDebug=1
  const debugRes = await fetch(`${base}/ops/analytics/raw?includeDebug=1`, { headers: adminHeaders });
  expect(debugRes.status).toBe(200);
  const debugRaw = (await debugRes.json()) as AnalyticsRawResponse;
  expect(debugRaw.meta.includeDebug).toBe(true);
  expect(debugRaw.meta.counts.journeyEvents).toBe(4);
  expect(debugRaw.meta.counts.journeyEventsDebugExcluded).toBe(0);
  expect(debugRaw.journeyEvents).toHaveLength(4);

  // Export with explicit from/to window capturing oldDate as well
  const fromIso = new Date(oldDate.getTime() - 60_000).toISOString();
  const toIso = new Date(now.getTime() + 60_000).toISOString();
  const rangeRes = await fetch(
    `${base}/ops/analytics/raw?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`,
    { headers: adminHeaders },
  );
  expect(rangeRes.status).toBe(200);
  const rangeRaw = (await rangeRes.json()) as AnalyticsRawResponse;
  expect(rangeRaw.meta.window.days).toBeNull();
  expect(rangeRaw.meta.counts.intakeEvents).toBe(2);
  expect(rangeRaw.meta.counts.assistantRuns).toBe(3);
  expect(rangeRaw.meta.counts.clues).toBe(2);
  expect(rangeRaw.meta.counts.searchMisses).toBe(2);
  expect(rangeRaw.meta.counts.feedbacks).toBe(2);
});
