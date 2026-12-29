import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  AnalyticsRawResponse,
  JourneyAtomicEventInput,
  JourneyBatchResponse,
} from '@walker/shared/ops';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const API_DIST_MAIN = path.join(REPO_ROOT, 'apps/api/dist/main.js');
const PRISMA_SCHEMA = path.join(REPO_ROOT, 'apps/api/prisma/schema.prisma');
const DIAGNOSE_PY = path.join(REPO_ROOT, 'scripts/analytics/diagnose.py');

interface MockGeminiServer {
  port: number;
  requests: Array<{ method: string; url: string; body: string }>;
  waitForNextStreamStarted: () => Promise<void>;
  wasClientAborted: () => boolean;
  close: () => Promise<void>;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to allocate ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function startMockGeminiServer(holdDelayMs = 1500): Promise<MockGeminiServer> {
  const requests: Array<{ method: string; url: string; body: string }> = [];
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const activeSockets = new Set<net.Socket>();
  let streamStartedResolve: (() => void) | null = null;
  let streamStartedPromise = new Promise<void>((resolve) => {
    streamStartedResolve = resolve;
  });
  let clientAborted = false;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        body: rawBody,
      });

      if (req.method === 'POST' && /\/interactions(?:\?.*)?$/.test(req.url ?? '')) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(
          `event: interaction.created\ndata: ${JSON.stringify({
            event_type: 'interaction.created',
            interaction: { id: 'v1_golden_mock_1' },
          })}\n\n`,
        );

        streamStartedResolve?.();
        streamStartedResolve = null;

        let finished = false;
        const timer = setTimeout(() => {
          activeTimers.delete(timer);
          if (finished || res.writableEnded || res.destroyed) return;
          finished = true;
          const payload = JSON.stringify({
            bucketId: 'coding',
            nextStep: '先梳理一个小步骤，再逐步验证。',
            citations: [],
            quickReplies: ['继续'],
          });
          res.write(
            `event: step.delta\ndata: ${JSON.stringify({
              event_type: 'step.delta',
              delta: { type: 'text', text: payload },
            })}\n\n`,
          );
          res.write(
            `event: interaction.completed\ndata: ${JSON.stringify({
              event_type: 'interaction.completed',
              interaction: {
                id: 'v1_golden_mock_1',
                usage: {
                  total_input_tokens: 42,
                  total_output_tokens: 24,
                  total_cached_tokens: 0,
                },
              },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
        }, holdDelayMs);
        activeTimers.add(timer);

        const onClose = () => {
          if (!finished && !res.writableEnded) {
            clientAborted = true;
          }
          finished = true;
          clearTimeout(timer);
          activeTimers.delete(timer);
        };
        req.on('close', onClose);
        res.on('close', onClose);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not-found' }));
    });
  });

  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind mock Gemini server'));
        return;
      }
      resolve({
        port: addr.port,
        requests,
        waitForNextStreamStarted: () => streamStartedPromise,
        wasClientAborted: () => clientAborted,
        close: () =>
          new Promise<void>((resClose) => {
            for (const t of activeTimers) clearTimeout(t);
            activeTimers.clear();
            for (const s of activeSockets) s.destroy();
            server.close(() => resClose());
          }),
      });
    });
  });
}

async function waitForApiReady(
  baseUrl: string,
  child: ChildProcess,
  logs: () => string,
  timeoutMs = 25_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API process exited prematurely (code=${child.exitCode}):\n${logs()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.status === 200) return;
    } catch {
      // keep polling until port is listening
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for API /health after ${timeoutMs}ms:\n${logs()}`);
}

async function stopChildProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      resolve();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function waitForCondition<T>(
  fn: () => Promise<T | null>,
  timeoutMs = 5_000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result !== null) return result;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function extractCookie(res: Response): string | null {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return null;
  const pair = setCookie.split(';', 1)[0]?.trim();
  return pair && pair.includes('=') ? pair : null;
}

test('Golden E2E: 5 visitor journeys -> real HTTP API -> /ops/analytics/raw -> diagnose.py (Modules A-F)', async () => {
  if (!fs.existsSync(API_DIST_MAIN)) {
    const buildRes = spawnSync('pnpm', ['build:api'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: 'pipe',
      shell: process.platform === 'win32',
    });
    assert.equal(
      buildRes.status,
      0,
      `pnpm build:api failed:\n${buildRes.stdout ?? ''}\n${buildRes.stderr ?? ''}`,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-golden-e2e-'));
  let mockGemini: MockGeminiServer | null = null;
  let apiProc: ChildProcess | null = null;

  try {
    const dbDir = path.join(tmpDir, 'db');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'golden.test.db');
    const databaseUrl = `file:${dbPath}`;

    const modelHome = path.join(tmpDir, 'model-home');
    fs.mkdirSync(modelHome, { recursive: true });

    const snapshotDir = path.join(tmpDir, 'snapshots');
    const manifestPath = path.join(tmpDir, 'control/deletion-manifest.json');
    const restoreGatePath = path.join(tmpDir, 'control/restore.pending');
    const outDir = path.join(tmpDir, 'diagnose-out');
    const jsonlDir = path.join(tmpDir, 'diagnose-jsonl');

    // Push Prisma schema into isolated SQLite .test.db
    const pushRes = spawnSync(
      'pnpm',
      [
        '--filter',
        '@walker/api',
        'exec',
        'prisma',
        'db',
        'push',
        '--schema',
        PRISMA_SCHEMA,
        '--skip-generate',
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          WALKER_DB_PROVIDER: 'sqlite',
        },
        shell: process.platform === 'win32',
      },
    );
    assert.equal(
      pushRes.status,
      0,
      `prisma db push failed:\n${pushRes.stdout ?? ''}\n${pushRes.stderr ?? ''}`,
    );

    mockGemini = await startMockGeminiServer(1500);
    fs.writeFileSync(
      path.join(modelHome, 'settings.yaml'),
      [
        'llm-pi-ai:',
        '  providers:',
        '    google:',
        `      baseURL: http://127.0.0.1:${mockGemini.port}`,
        '      models:',
        '        - id: gemini-3.5-flash-lite',
        'agent-default-model:',
        '  provider: google',
        '  model: gemini-3.5-flash-lite',
        '',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(modelHome, 'credentials.env'),
      'GEMINI_API_KEY=test-key\n',
      { mode: 0o600 },
    );

    const apiPort = await getFreePort();
    const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
    const adminToken = `golden-e2e-admin-${crypto.randomUUID()}`;

    const apiLogs: string[] = [];
    apiProc = spawn(process.execPath, [API_DIST_MAIN], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        DATABASE_URL: databaseUrl,
        WALKER_DB_PROVIDER: 'sqlite',
        WALKER_MODEL_HOME: modelHome,
        WALKER_DELETION_MANIFEST_PATH: manifestPath,
        WALKER_RESTORE_GATE_FILE: restoreGatePath,
        WALKER_PUBLIC_SNAPSHOT_DIR: snapshotDir,
        WALKER_ADMIN_TOKEN: adminToken,
        WALKER_ANON_COOKIE_SECURE: '0',
        WALKER_PUBLIC_ORIGINS: `127.0.0.1:${apiPort},localhost:${apiPort}`,
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-key',
        GOOGLE_API_KEY: 'test-key',
        WALKER_BUILD_VERSION: 'golden-e2e-test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    apiProc.stdout?.on('data', (chunk: Buffer) => apiLogs.push(chunk.toString('utf8')));
    apiProc.stderr?.on('data', (chunk: Buffer) => apiLogs.push(chunk.toString('utf8')));

    await waitForApiReady(apiBaseUrl, apiProc, () => apiLogs.join(''));

    let totalJourneyEventsSent = 0;
    const postJourneyBatch = async (
      visitId: string,
      events: JourneyAtomicEventInput[],
      cookieJar: { cookie: string | null },
    ): Promise<JourneyBatchResponse> => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      };
      if (cookieJar.cookie) headers.cookie = cookieJar.cookie;

      const res = await fetch(`${apiBaseUrl}/journey-events`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ visitId, debug: true, events }),
      });
      assert.equal(res.status, 202, `POST /journey-events failed for ${visitId}: ${res.status}`);
      const setCookie = extractCookie(res);
      if (setCookie) cookieJar.cookie = setCookie;
      const body = (await res.json()) as JourneyBatchResponse;
      assert.equal(body.recorded, events.length);
      assert.equal(body.duplicates, 0);
      totalJourneyEventsSent += events.length;
      return body;
    };

    const baseTs = Date.now() - 120_000;

    // Scenario 1: / 1s shallow bounce -> casual_exit, activeDwellMs in 800..1500
    const s1Cookie = { cookie: null as string | null };
    const t1 = baseTs;
    await postJourneyBatch(
      'visit_golden_s1',
      [
        {
          eventId: 'evt-golden-s1-1',
          type: 'perf',
          clientTs: t1,
          path: '/',
          props: {
            viewport: 'mobile',
            inAppBrowser: 'wechat',
            lcpMs: 1200,
            ttfbMs: 180,
            referrerHost: 't.co',
          },
        },
        {
          eventId: 'evt-golden-s1-2',
          type: 'nav',
          clientTs: t1 + 10,
          path: '/',
          props: { path: '/', fromPath: null },
        },
        {
          eventId: 'evt-golden-s1-3',
          type: 'vis',
          clientTs: t1 + 10,
          path: '/',
          props: { state: 'visible', reason: 'visibilitychange' },
        },
        {
          eventId: 'evt-golden-s1-4',
          type: 'vis',
          clientTs: t1 + 1010,
          path: '/',
          props: { state: 'hidden', reason: 'pagehide' },
        },
      ],
      s1Cookie,
    );

    // Scenario 2: /posts/design-principles scroll [1000,20] -> [15000,80] + 35s active dwell -> good_exit
    const s2Cookie = { cookie: null as string | null };
    const t2 = baseTs + 20_000;
    await postJourneyBatch(
      'visit_golden_s2',
      [
        {
          eventId: 'evt-golden-s2-1',
          type: 'perf',
          clientTs: t2,
          path: '/posts/design-principles',
          props: {
            viewport: 'desktop',
            inAppBrowser: 'none',
            lcpMs: 900,
            ttfbMs: 120,
            referrerHost: 'www.google.com',
          },
        },
        {
          eventId: 'evt-golden-s2-2',
          type: 'nav',
          clientTs: t2,
          path: '/posts/design-principles',
          props: { path: '/posts/design-principles', fromPath: null },
        },
        {
          eventId: 'evt-golden-s2-3',
          type: 'vis',
          clientTs: t2,
          path: '/posts/design-principles',
          props: { state: 'visible', reason: 'visibilitychange' },
        },
        {
          eventId: 'evt-golden-s2-4',
          type: 'scroll',
          clientTs: t2 + 15_000,
          path: '/posts/design-principles',
          props: {
            points: [
              [1000, 20],
              [15000, 80],
            ],
          },
        },
        {
          eventId: 'evt-golden-s2-5',
          type: 'vis',
          clientTs: t2 + 35_000,
          path: '/posts/design-principles',
          props: { state: 'hidden', reason: 'visibilitychange' },
        },
      ],
      s2Cookie,
    );

    // Scenario 3: /tools ask_focus + ask_starter_pick + exit without ask_send -> friction_exit (ask_hesitation_no_send)
    const s3Cookie = { cookie: null as string | null };
    const t3 = baseTs + 60_000;
    await postJourneyBatch(
      'visit_golden_s3',
      [
        {
          eventId: 'evt-golden-s3-1',
          type: 'perf',
          clientTs: t3,
          path: '/tools',
          props: { viewport: 'desktop', inAppBrowser: 'none', lcpMs: 1100, ttfbMs: 140 },
        },
        {
          eventId: 'evt-golden-s3-2',
          type: 'nav',
          clientTs: t3,
          path: '/tools',
          props: { path: '/tools', fromPath: null },
        },
        {
          eventId: 'evt-golden-s3-3',
          type: 'vis',
          clientTs: t3,
          path: '/tools',
          props: { state: 'visible', reason: 'visibilitychange' },
        },
        {
          eventId: 'evt-golden-s3-4',
          type: 'act',
          clientTs: t3 + 2_000,
          path: '/tools',
          props: { action: 'ask_focus', surface: 'tools' },
        },
        {
          eventId: 'evt-golden-s3-5',
          type: 'act',
          clientTs: t3 + 4_000,
          path: '/tools',
          props: { action: 'ask_starter_pick', surface: 'tools', label: 'AI 工作流卡点' },
        },
        {
          eventId: 'evt-golden-s3-6',
          type: 'vis',
          clientTs: t3 + 12_000,
          path: '/tools',
          props: { state: 'hidden', reason: 'pagehide' },
        },
      ],
      s3Cookie,
    );

    // Scenario 4: /tools ask_send + real POST /intake/stream aborted mid-flight + ask_stop -> friction_exit
    const s4Cookie = { cookie: null as string | null };
    const s4VisitId = 'visit_golden_s4';
    const s4ReqId = 'req_golden_s4_abort';
    const t4 = Date.now() - 2_000;
    await postJourneyBatch(
      s4VisitId,
      [
        {
          eventId: 'evt-golden-s4-1',
          type: 'perf',
          clientTs: t4,
          path: '/tools',
          props: { viewport: 'mobile', inAppBrowser: 'x', lcpMs: 1300, ttfbMs: 200 },
        },
        {
          eventId: 'evt-golden-s4-2',
          type: 'nav',
          clientTs: t4,
          path: '/tools',
          props: { path: '/tools', fromPath: null },
        },
        {
          eventId: 'evt-golden-s4-3',
          type: 'vis',
          clientTs: t4,
          path: '/tools',
          props: { state: 'visible', reason: 'visibilitychange' },
        },
        {
          eventId: 'evt-golden-s4-4',
          type: 'act',
          clientTs: Date.now(),
          path: '/tools',
          props: { action: 'ask_send', surface: 'tools', clientRequestId: s4ReqId },
        },
      ],
      s4Cookie,
    );
    assert.ok(s4Cookie.cookie, 'Scenario 4 should receive walker-anon cookie');

    const abortController = new AbortController();
    const streamRes = await fetch(`${apiBaseUrl}/intake/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: s4Cookie.cookie,
      },
      body: JSON.stringify({
        body: '我想把 AI 工作流接进日常写作和研究流程里',
        visitId: s4VisitId,
        clientRequestId: s4ReqId,
      }),
      signal: abortController.signal,
    });
    assert.equal(streamRes.status, 200, 'POST /intake/stream should start SSE response with 200');

    await mockGemini.waitForNextStreamStarted();
    await new Promise((r) => setTimeout(r, 100));
    const stopTs = Date.now();
    abortController.abort();
    await streamRes.body?.cancel().catch(() => {});

    await postJourneyBatch(
      s4VisitId,
      [
        {
          eventId: 'evt-golden-s4-5',
          type: 'act',
          clientTs: stopTs,
          path: '/tools',
          props: { action: 'ask_stop', surface: 'tools', clientRequestId: s4ReqId },
        },
        {
          eventId: 'evt-golden-s4-6',
          type: 'vis',
          clientTs: stopTs + 200,
          path: '/tools',
          props: { state: 'hidden', reason: 'pagehide' },
        },
      ],
      s4Cookie,
    );

    // Scenario 5: /me act:outbound_link -> converted
    const s5Cookie = { cookie: null as string | null };
    const t5 = baseTs + 90_000;
    await postJourneyBatch(
      'visit_golden_s5',
      [
        {
          eventId: 'evt-golden-s5-1',
          type: 'perf',
          clientTs: t5,
          path: '/me',
          props: { viewport: 'desktop', inAppBrowser: 'none', lcpMs: 800, ttfbMs: 100 },
        },
        {
          eventId: 'evt-golden-s5-2',
          type: 'nav',
          clientTs: t5,
          path: '/me',
          props: { path: '/me', fromPath: null },
        },
        {
          eventId: 'evt-golden-s5-3',
          type: 'vis',
          clientTs: t5,
          path: '/me',
          props: { state: 'visible', reason: 'visibilitychange' },
        },
        {
          eventId: 'evt-golden-s5-4',
          type: 'act',
          clientTs: t5 + 3_000,
          path: '/me',
          props: {
            action: 'outbound_link',
            surface: 'me',
            target: 'https://github.com/AdgaiWalker',
          },
        },
        {
          eventId: 'evt-golden-s5-5',
          type: 'vis',
          clientTs: t5 + 4_000,
          path: '/me',
          props: { state: 'hidden', reason: 'pagehide' },
        },
      ],
      s5Cookie,
    );

    // Verify mock Gemini server was hit & aborted mid-flight
    assert.equal(mockGemini.requests.length, 1, 'Expected exactly 1 upstream Gemini Interactions request');
    assert.equal(mockGemini.wasClientAborted(), true, 'Upstream Gemini SSE stream should observe client abort');

    // Wait for server match.intake fail(client-abort) row to be committed and visible via /ops/analytics/raw
    const rawWithDebug = await waitForCondition<AnalyticsRawResponse>(async () => {
      const res = await fetch(`${apiBaseUrl}/ops/analytics/raw?includeDebug=1`, {
        headers: { 'x-admin-token': adminToken },
      });
      assert.equal(res.status, 200);
      const payload = (await res.json()) as AnalyticsRawResponse;
      const hasFail = payload.intakeEvents.some(
        (ev) =>
          ev.event === 'fail' &&
          ev.failCode === 'client-abort' &&
          ev.props?.clientRequestId === s4ReqId,
      );
      return hasFail ? payload : null;
    }, 5_000);

    // Default /ops/analytics/raw (without includeDebug=1) must exclude debug events
    const rawDefaultRes = await fetch(`${apiBaseUrl}/ops/analytics/raw`, {
      headers: { 'x-admin-token': adminToken },
    });
    assert.equal(rawDefaultRes.status, 200);
    const rawDefault = (await rawDefaultRes.json()) as AnalyticsRawResponse;
    assert.equal(rawDefault.meta.includeDebug, false);
    assert.equal(rawDefault.meta.counts.journeyEvents, 0);
    assert.equal(rawDefault.meta.counts.journeyEventsDebugExcluded, totalJourneyEventsSent);
    assert.equal(totalJourneyEventsSent, 26);

    // Assert Scenario 4 server match.intake fail props
    const s4FailEvent = rawWithDebug.intakeEvents.find(
      (ev) =>
        ev.event === 'fail' &&
        ev.failCode === 'client-abort' &&
        ev.props?.clientRequestId === s4ReqId,
    );
    assert.ok(s4FailEvent, 'Expected match.intake fail(client-abort) event');
    assert.equal(s4FailEvent.props?.visitId, s4VisitId);
    assert.equal(s4FailEvent.props?.clientRequestId, s4ReqId);
    assert.equal(s4FailEvent.props?.answer, null);
    assert.equal(s4FailEvent.props?.interrupted, true);
    assert.equal(typeof s4FailEvent.props?.waitMs, 'number');
    assert.ok((s4FailEvent.props?.waitMs as number) > 0, 'waitMs should be > 0');

    // Write raw.json and run python3 scripts/analytics/diagnose.py
    const rawJsonPath = path.join(tmpDir, 'raw.json');
    fs.writeFileSync(rawJsonPath, JSON.stringify(rawWithDebug, null, 2), 'utf8');

    const diagRes = spawnSync(
      'python3',
      [
        DIAGNOSE_PY,
        '--input',
        rawJsonPath,
        '--out-dir',
        outDir,
        '--jsonl-dir',
        jsonlDir,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    assert.equal(
      diagRes.status,
      0,
      `diagnose.py failed:\n${diagRes.stdout ?? ''}\n${diagRes.stderr ?? ''}`,
    );

    const metrics = JSON.parse(
      fs.readFileSync(path.join(outDir, 'metrics.json'), 'utf8'),
    ) as {
      audit: {
        counts_match: boolean;
        ask_send_client: number;
        intake_server_terminal: number;
        intake_client_aborts: number;
        matched_client_request_ids: string[];
      };
      summary: {
        total_sessions: number;
        probe_sessions: number;
        exit_counts: Record<string, number>;
      };
      markov: {
        transitions: Record<string, unknown>;
      };
    };

    const replays = JSON.parse(
      fs.readFileSync(path.join(outDir, 'friction_replays.json'), 'utf8'),
    ) as Array<{
      visitId: string;
      exit_class: string;
      friction_reason: string | null;
      intake_qa: Array<{
        event: string;
        failCode: string | null;
        clientRequestId: string | null;
        waitMs: number | null;
        answer: string | null;
      }>;
    }>;

    // Module A & Summary & Markov assertions
    assert.equal(metrics.audit.counts_match, true);
    assert.ok(metrics.audit.matched_client_request_ids.length >= 1);
    assert.ok(metrics.audit.matched_client_request_ids.includes(s4ReqId));
    assert.equal(metrics.summary.total_sessions, 5);
    assert.equal(metrics.summary.probe_sessions, 0);
    assert.deepEqual(metrics.summary.exit_counts, {
      converted: 1,
      good_exit: 1,
      casual_exit: 1,
      friction_exit: 2,
    });
    assert.ok(Object.keys(metrics.markov.transitions).length > 0);

    // JSONL export assertions
    const expectedJsonlFiles = [
      'journey_events.jsonl',
      'intake_events.jsonl',
      'assistant_runs.jsonl',
      'clues.jsonl',
      'search_misses.jsonl',
      'feedbacks.jsonl',
      'likes.jsonl',
      'sessions.jsonl',
    ];
    for (const file of expectedJsonlFiles) {
      assert.ok(fs.existsSync(path.join(jsonlDir, file)), `Missing JSONL file: ${file}`);
    }

    const sessionRows = fs
      .readFileSync(path.join(jsonlDir, 'sessions.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(sessionRows.length, 5);

    const byVisit = new Map(sessionRows.map((row) => [String(row.visitId), row]));
    const s1 = byVisit.get('visit_golden_s1');
    const s2 = byVisit.get('visit_golden_s2');
    const s3 = byVisit.get('visit_golden_s3');
    const s4 = byVisit.get('visit_golden_s4');
    const s5 = byVisit.get('visit_golden_s5');

    assert.ok(s1 && s2 && s3 && s4 && s5);

    assert.equal(s1.exit_class, 'casual_exit');
    assert.ok(
      Number(s1.active_dwell_ms) >= 800 && Number(s1.active_dwell_ms) <= 1500,
      `Expected Scenario 1 active_dwell_ms in 800..1500, got ${s1.active_dwell_ms}`,
    );

    assert.equal(s2.exit_class, 'good_exit');
    assert.equal(s2.article_max_scroll_pct, 80);
    assert.ok(
      Number(s2.active_dwell_ms) >= 30_000,
      `Expected Scenario 2 active_dwell_ms >= 30000, got ${s2.active_dwell_ms}`,
    );

    assert.equal(s3.exit_class, 'friction_exit');
    assert.equal(s3.friction_reason, 'ask_hesitation_no_send');

    assert.equal(s4.exit_class, 'friction_exit');
    assert.ok(
      s4.friction_reason === 'intake_client_abort' ||
        s4.friction_reason === 'ask_stop_client_abort',
      `Unexpected Scenario 4 friction_reason: ${s4.friction_reason}`,
    );

    assert.equal(s5.exit_class, 'converted');
    assert.equal(s5.converted, true);

    // Friction replays assertions
    assert.equal(replays.length, 2);
    const replayByVisit = new Map(replays.map((r) => [r.visitId, r]));
    const r3 = replayByVisit.get('visit_golden_s3');
    const r4 = replayByVisit.get('visit_golden_s4');
    assert.ok(r3, 'friction_replays.json must include Scenario 3');
    assert.ok(r4, 'friction_replays.json must include Scenario 4');
    assert.equal(r3.friction_reason, 'ask_hesitation_no_send');
    assert.ok(
      r4.intake_qa.some(
        (qa) =>
          qa.event === 'fail' &&
          qa.failCode === 'client-abort' &&
          qa.clientRequestId === s4ReqId &&
          typeof qa.waitMs === 'number' &&
          qa.waitMs > 0 &&
          qa.answer === null,
      ),
      'Scenario 4 replay should include server client-abort intake_qa evidence',
    );
  } finally {
    await stopChildProcess(apiProc);
    if (mockGemini) await mockGemini.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
