/**
 * verify:integration —— 全栈前后端实时联调探针（4175 公开站 / 5174 管理台 / 8788 API）。
 *
 * 直接复用 @walker/shared 内的 SSOT 路由与流式帧解析器，逐条验证：
 * 1. 公开站读写与 SSE 流式 AI（/intake/stream、OmniBar site-search、文章详情页 post-detail）；
 * 2. 管理台凭据门禁（未鉴权 401）与全量只读契约（含 GET /graph）；
 * 3. 从 apps/api/.env 内存读取管理口令做鉴权请求，绝不回显任何凭据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADMIN_API_ROUTES,
  PUBLIC_API_ROUTES,
  parseAssistantStreamEvent,
  parseIntakeStreamEvent,
} from '../packages/shared/src/index';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ORIGIN = process.env.WALKER_INTEGRATION_WEB_ORIGIN?.trim() || 'http://127.0.0.1:4175';
const ADMIN_ORIGIN = process.env.WALKER_INTEGRATION_ADMIN_ORIGIN?.trim() || 'http://127.0.0.1:5174';

function readApiEnv(): Record<string, string> {
  const envFile = path.join(repoRoot, 'apps/api/.env');
  const out: Record<string, string> = {};
  if (!fs.existsSync(envFile)) return out;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    out[key] = val;
  }
  return out;
}

type CheckResult = { name: string; ok: boolean; ms: number; detail: string };

async function runCheck(name: string, fn: () => Promise<string>): Promise<CheckResult> {
  const started = Date.now();
  try {
    const detail = await fn();
    return { name, ok: true, ms: Date.now() - started, detail };
  } catch (error) {
    return {
      name,
      ok: false,
      ms: Date.now() - started,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; data: unknown }> {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  let data: unknown = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function consumeSse(url: string, body: unknown, timeoutMs = 25_000): Promise<Array<{ event: string; payload: unknown }>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('text/event-stream')) throw new Error(`非 SSE Content-Type: ${ct}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const frames: Array<{ event: string; payload: unknown }> = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf('\n\n')) >= 0) {
      const rawFrame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const eventLine = rawFrame.split('\n').find((l) => l.startsWith('event: '));
      const dataLine = rawFrame.split('\n').find((l) => l.startsWith('data: '));
      if (!eventLine || !dataLine) continue;
      frames.push({ event: eventLine.slice(7), payload: JSON.parse(dataLine.slice(6)) as unknown });
    }
  }
  return frames;
}

async function main(): Promise<void> {
  const apiEnv = readApiEnv();
  const adminToken = process.env.WALKER_ADMIN_TOKEN?.trim() || apiEnv.WALKER_ADMIN_TOKEN || '';
  const adminUser = process.env.WALKER_ADMIN_USERNAME?.trim() || apiEnv.WALKER_ADMIN_USERNAME || 'Dora';
  const adminHeaders: Record<string, string> = adminToken
    ? { 'x-admin-token': adminToken, 'x-admin-username': adminUser }
    : {};

  const checks: CheckResult[] = [];
  const expect200 = async (url: string, headers: Record<string, string> = {}) => {
    const { status, data } = await fetchJson(url, headers);
    if (status !== 200) throw new Error(`HTTP ${status}: ${JSON.stringify(data).slice(0, 120)}`);
    return data as Record<string, unknown>;
  };

  checks.push(await runCheck('GET /api/health (4175)', async () => {
    const d = await expect200(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.health}`);
    if (!d.ok || !d.db) throw new Error(`健康检查异常: ${JSON.stringify(d)}`);
    return `aiEnabled=${String(d.aiEnabled)}`;
  }));

  checks.push(await runCheck('GET /api/intake/config (4175)', async () => {
    const d = await expect200(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.intakeConfig}`);
    if (typeof d.guestQuota !== 'number' || d.guestQuota <= 0) throw new Error('guestQuota 非法');
    return `guestQuota=${d.guestQuota}`;
  }));

  checks.push(await runCheck('GET /api/likes?path=/posts/design-principles', async () => {
    const d = await expect200(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.likes('/posts/design-principles')}`);
    if (typeof d.count !== 'number') throw new Error('likes.count 非数字');
    return `count=${d.count}`;
  }));

  checks.push(await runCheck('GET placement post-detail/design-principles', async () => {
    const d = await expect200(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.assistantPlacement('post-detail', 'design-principles')}`);
    if (!d.available) throw new Error('design-principles 尚未进入有效公开快照');
    return `defaultMember=${String(d.defaultMemberKey)}`;
  }));

  checks.push(await runCheck('GET placement site-search/site-public', async () => {
    const d = await expect200(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.assistantPlacement('site-search', 'site-public')}`);
    if (!d.available) throw new Error('site-search/site-public 不可用');
    return `defaultMember=${String(d.defaultMemberKey)}`;
  }));

  checks.push(await runCheck('POST /api/intake/stream (SSE)', async () => {
    const frames = await consumeSse(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.intakeStream}`, {
      body: '我在用 Vite 做静态站点预览，接口联调怎么一次测全？',
      source: 'tools-visitor',
    });
    let deltaCount = 0;
    let doneText = '';
    let aiUsed = false;
    for (const f of frames) {
      const parsed = parseIntakeStreamEvent(f.payload);
      if (!parsed || parsed.type !== f.event) throw new Error(`非法帧: ${f.event}`);
      if (parsed.type === 'error') throw new Error(`服务端流报错: ${parsed.code}`);
      if (parsed.type === 'delta') deltaCount += 1;
      if (parsed.type === 'done') {
        doneText = parsed.result.nextStep;
        aiUsed = parsed.result.aiUsedFlag;
      }
    }
    if (!doneText || doneText.length < 4) throw new Error('流未交付有效 nextStep');
    return `deltas=${deltaCount}, ai=${aiUsed}, len=${doneText.length}`;
  }));

  checks.push(await runCheck('POST /api/assistant/stream (site-search)', async () => {
    const frames = await consumeSse(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.assistantStream}`, {
      body: '本站的设计原则文章核心在讲什么？',
      source: 'assistant-stream',
      placementKey: 'site-search',
      scopeSlug: 'site-public',
    });
    let answer = '';
    let aiUsed = false;
    for (const f of frames) {
      const parsed = parseAssistantStreamEvent(f.payload);
      if (!parsed || parsed.type !== f.event) throw new Error(`非法帧: ${f.event}`);
      if (parsed.type === 'error') throw new Error(`服务端流报错: ${parsed.code}`);
      if (parsed.type === 'done') {
        answer = parsed.result.answer;
        aiUsed = parsed.result.aiUsedFlag;
      }
    }
    if (!aiUsed || answer.includes('当前 AI 未启用')) throw new Error(`意外走入假规则文案: ${answer.slice(0, 60)}`);
    return `ai=${aiUsed}, len=${answer.length}`;
  }));

  checks.push(await runCheck('POST /api/assistant/stream (post-detail/design-principles)', async () => {
    const frames = await consumeSse(`${WEB_ORIGIN}/api${PUBLIC_API_ROUTES.assistantStream}`, {
      body: '请概括本文里的 3 秒盲看原则。',
      source: 'assistant-stream',
      placementKey: 'post-detail',
      scopeSlug: 'design-principles',
    });
    let answer = '';
    let aiUsed = false;
    for (const f of frames) {
      const parsed = parseAssistantStreamEvent(f.payload);
      if (!parsed || parsed.type !== f.event) throw new Error(`非法帧: ${f.event}`);
      if (parsed.type === 'error') throw new Error(`服务端流报错: ${parsed.code}`);
      if (parsed.type === 'done') {
        answer = parsed.result.answer;
        aiUsed = parsed.result.aiUsedFlag;
      }
    }
    if (!aiUsed) throw new Error(`未触发真实 AI: ${answer.slice(0, 60)}`);
    return `ai=${aiUsed}, len=${answer.length}`;
  }));

  if (adminToken) {
    checks.push(await runCheck('GET /api/ops/capabilities unauth -> 401 (5174)', async () => {
      const { status } = await fetchJson(`${ADMIN_ORIGIN}/api${ADMIN_API_ROUTES.capabilities}`);
      if (status !== 401) throw new Error(`期望 401，实得 ${status}`);
      return '401 blocked';
    }));
  }

  const adminGets: Array<[string, string, (d: Record<string, unknown>) => string]> = [
    ['GET /api/ops/capabilities', ADMIN_API_ROUTES.capabilities, (d) => `git=${String(d.gitAvailable)}`],
    ['GET /api/admin/content/ledger', ADMIN_API_ROUTES.contentLedger, (d) => `items=${Array.isArray(d.items) ? d.items.length : 0}`],
    ['GET /api/graph/health', ADMIN_API_ROUTES.graphHealth, (d) => `notes=${String((d.totals as Record<string, unknown> | undefined)?.notes)}`],
    ['GET /api/graph', ADMIN_API_ROUTES.graph, (d) => {
      const nodes = Array.isArray(d.nodes) ? d.nodes.length : 0;
      const edges = Array.isArray(d.edges) ? d.edges.length : 0;
      if (nodes === 0 || edges === 0) throw new Error('图谱节点或边为空');
      return `nodes=${nodes}, edges=${edges}`;
    }],
    ['GET /api/ops/activity/counts', ADMIN_API_ROUTES.activityCounts, (d) => `keys=${Object.keys(d).length}`],
    ['GET /api/ops/runtime/metrics', ADMIN_API_ROUTES.runtimeMetrics, (d) => `requests=${String(d.totalRequests ?? Object.keys(d).length)}`],
    ['GET /api/ops/model-config', ADMIN_API_ROUTES.modelConfig, (d) => `default=${String(d.defaultProvider)}/${String(d.defaultModel)}`],
    ['GET /api/ops/guest-quota', ADMIN_API_ROUTES.guestQuota, (d) => `quota=${String(d.quota)}`],
    ['GET /api/admin/content/sync/status', ADMIN_API_ROUTES.contentSyncStatus, (d) => `ahead=${String(d.ahead ?? 0)}, behind=${String(d.behind ?? 0)}`],
    ['GET /api/admin/content/design-principles/history', ADMIN_API_ROUTES.contentHistory('design-principles'), (d) => `versions=${Array.isArray(d.versions) ? d.versions.length : 0}`],
  ];

  for (const [label, route, validate] of adminGets) {
    checks.push(await runCheck(`${label} (5174)`, async () => {
      const d = await expect200(`${ADMIN_ORIGIN}/api${route}`, adminHeaders);
      return validate(d);
    }));
  }

  let passed = 0;
  for (const c of checks) {
    const icon = c.ok ? '✓' : '✗';
    console.log(`${icon} ${c.name.padEnd(54)} ${String(c.ms).padStart(5)}ms  ${c.detail}`);
    if (c.ok) passed += 1;
  }
  console.log(`\n全栈联调结果：${passed}/${checks.length} 通过`);
  if (passed !== checks.length) process.exit(1);
}

void main();
