import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FsModelDirectory } from './fs-model-directory';
import {
  ASSISTANT_RESPONSE_SCHEMA,
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODEL,
  GeminiDirectRunner,
  SITE_TOOLS_RESPONSE_SCHEMA,
  thinkingLevelForGeminiModel,
  type GeminiClientFactory,
  type GeminiClientLike,
  type GeminiInteractionStreamEvent,
} from './gemini-direct.runner';

const tempDirs: string[] = [];
const originalGeminiKey = process.env.GEMINI_API_KEY;
const originalGoogleKey = process.env.GOOGLE_API_KEY;

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalGeminiKey;
  if (originalGoogleKey === undefined) delete process.env.GOOGLE_API_KEY;
  else process.env.GOOGLE_API_KEY = originalGoogleKey;
});

function makeDirectory(files: { settings?: string; credentials?: string } = {}): FsModelDirectory {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-gemini-runner-'));
  tempDirs.push(dir);
  if (files.settings !== undefined) fs.writeFileSync(path.join(dir, 'settings.yaml'), files.settings);
  if (files.credentials !== undefined) fs.writeFileSync(path.join(dir, 'credentials.env'), files.credentials);
  return new FsModelDirectory(dir);
}

async function* streamOf(events: GeminiInteractionStreamEvent[]) {
  for (const event of events) yield event;
}

describe('GeminiDirectRunner', () => {
  it('thinkingLevelForGeminiModel：flash-lite 用 minimal，其余型号用 low', () => {
    expect(thinkingLevelForGeminiModel('gemini-3.5-flash-lite')).toBe('minimal');
    expect(thinkingLevelForGeminiModel('gemini-3.1-flash-lite')).toBe('minimal');
    expect(thinkingLevelForGeminiModel('gemini-helium')).toBe('low');
    expect(thinkingLevelForGeminiModel('gemini-4-hydrogen')).toBe('low');
  });

  it('resolveTarget：仅在 google 为默认或未设默认且有凭据时激活', () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    // 无凭据 → 不激活
    const noKey = new GeminiDirectRunner(makeDirectory());
    expect(noKey.isActive()).toBe(false);
    expect(noKey.resolveTarget()).toBeNull();

    // 默认提供方是 deepseek-official → 即使有 GEMINI_API_KEY 也不抢占
    const otherDefault = new GeminiDirectRunner(
      makeDirectory({
        settings: ['agent-default-model:', '  provider: deepseek-official', '  model: deepseek-flash', ''].join('\n'),
        credentials: 'GEMINI_API_KEY=g-secret\n',
      }),
    );
    expect(otherDefault.isActive()).toBe(false);

    // 未设默认 + credentials.env 有 GEMINI_API_KEY → 激活并使用默认 flash-lite
    const implicit = new GeminiDirectRunner(makeDirectory({ credentials: 'GEMINI_API_KEY=g-secret\n' }));
    expect(implicit.resolveTarget()).toEqual({ transport: 'sdk', model: DEFAULT_GEMINI_MODEL, apiKey: 'g-secret' });

    // 显式 google + 自定义 baseURL + 环境变量回落
    process.env.GOOGLE_API_KEY = 'env-google-key';
    const explicit = new GeminiDirectRunner(
      makeDirectory({
        settings: [
          'llm-pi-ai:',
          '  providers:',
          '    google:',
          '      baseURL: https://proxy.example.com/',
          '      models:',
          '        - id: gemini-4-hydrogen',
          'agent-default-model:',
          '  provider: google',
          '  model: gemini-helium',
          '',
        ].join('\n'),
      }),
    );
    expect(explicit.resolveTarget()).toEqual({
      transport: 'sdk',
      model: 'gemini-helium',
      apiKey: 'env-google-key',
      baseUrl: 'https://proxy.example.com',
    });
  });

  it('resolveTarget & run：仅在显式 google 且无 Key 时启用 CLI 回退，支持 NDJSON 流式与 503 回退', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-gemini-cli-'));
    tempDirs.push(dir);
    const mockCli = path.join(dir, 'mock-gemini-api.mjs');
    const argsLog = path.join(dir, 'args.json');
    fs.writeFileSync(
      mockCli,
      `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const model = args[args.indexOf('-m') + 1];
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args));
let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;
if (model === 'gemini-helium') {
  process.stderr.write('503 service_unavailable: high demand\\n');
  process.exit(1);
}
const events = [
  { data: { event_type: 'interaction.created', interaction: { id: 'v1_cli_1' } } },
  { data: { event_type: 'step.delta', delta: { type: 'text', text: '{"bucketId":"default","nextStep":"你好！' } } },
  { data: { event_type: 'step.delta', delta: { type: 'text', text: '我是 Walker 站内助手。","citations":[],"quickReplies":["继续"]}' } } },
  { data: { event_type: 'interaction.completed', interaction: { id: 'v1_cli_1', usage: { total_input_tokens: 12, total_output_tokens: 18, total_cached_tokens: 2 } } } },
];
for (const e of events) process.stdout.write(JSON.stringify(e) + '\\n');
`,
      { mode: 0o755 },
    );

    // 未设默认提供方 → 即使传入 cliBinOverride 也不激活 CLI
    const noDefault = new GeminiDirectRunner(makeDirectory(), undefined, mockCli);
    expect(noDefault.isActive()).toBe(false);

    // 默认提供方为其他 → 也不激活 CLI
    const otherDefault = new GeminiDirectRunner(
      makeDirectory({
        settings: ['agent-default-model:', '  provider: deepseek-official', '  model: deepseek-flash', ''].join('\n'),
      }),
      undefined,
      mockCli,
    );
    expect(otherDefault.isActive()).toBe(false);

    // 显式 google + 无 Key → 走 CLI 并完成 503 回退
    const cliRunner = new GeminiDirectRunner(
      makeDirectory({
        settings: ['agent-default-model:', '  provider: google', '  model: gemini-helium', ''].join('\n'),
      }),
      undefined,
      mockCli,
    );
    expect(cliRunner.resolveTarget()).toEqual({ transport: 'cli', model: 'gemini-helium', cliBin: mockCli });

    const deltas: string[] = [];
    const res = await cliRunner.run({
      prompt: '你好',
      responseSchema: SITE_TOOLS_RESPONSE_SCHEMA,
      sessionId: 'v1_prev',
      onText: (d) => deltas.push(d),
    });

    expect(res.fallbackUsed).toBe(true);
    expect(res.model).toBe(FALLBACK_GEMINI_MODEL);
    expect(res.sessionId).toBe('v1_cli_1');
    expect(res.usage).toEqual({ inputTokens: 12, outputTokens: 18, cacheReadTokens: 2 });
    expect(deltas.join('')).toContain('我是 Walker 站内助手。');
    const seenArgs = JSON.parse(fs.readFileSync(argsLog, 'utf8')) as string[];
    expect(seenArgs).toContain('--previous-interaction-id');
    expect(seenArgs).toContain('v1_prev');
  });

  it('run：流式聚合文本、捕获 usage/sessionId，仅对 v1_* 透传 previous_interaction_id', async () => {
    const calls: unknown[] = [];
    const client: GeminiClientLike = {
      interactions: {
        async create(params) {
          calls.push(params);
          return streamOf([
            { event_type: 'interaction.created', interaction: { id: 'v1_turn_1' } },
            { event_type: 'step.delta', delta: { type: 'text', text: '{"answer":"你' } },
            { event_type: 'step.delta', delta: { type: 'thought_summary', text: '忽略思考' } },
            { event_type: 'step.delta', delta: { type: 'text', text: '好，Walker 站内助手"}', } },
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'v1_turn_1',
                usage: { total_input_tokens: 120, total_output_tokens: 30, total_cached_tokens: 40 },
              },
            },
          ]);
        },
      },
    };
    const runner = new GeminiDirectRunner(
      makeDirectory({ credentials: 'GEMINI_API_KEY=g-secret\n' }),
      (() => client) as GeminiClientFactory,
    );
    const deltas: string[] = [];
    const res1 = await runner.run({
      prompt: '你好',
      responseSchema: ASSISTANT_RESPONSE_SCHEMA,
      sessionId: 'dsh-old-session',
      onText: (d) => deltas.push(d),
    });

    expect(deltas).toEqual(['{"answer":"你', '好，Walker 站内助手"}']);
    expect(res1.output).toBe('{"answer":"你好，Walker 站内助手"}');
    expect(res1.sessionId).toBe('v1_turn_1');
    expect(res1.usage).toEqual({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 40 });
    expect(res1.firstChunkMs).toBeGreaterThanOrEqual(0);
    expect(res1.fallbackUsed).toBe(false);
    expect((calls[0] as Record<string, unknown>).previous_interaction_id).toBeUndefined();
    expect((calls[0] as Record<string, unknown>).generation_config).toEqual({ thinking_level: 'minimal' });

    // 第二轮带 v1_* 才透传 previous_interaction_id
    await runner.run({
      prompt: '继续',
      responseSchema: SITE_TOOLS_RESPONSE_SCHEMA,
      sessionId: 'v1_turn_1',
    });
    expect((calls[1] as Record<string, unknown>).previous_interaction_id).toBe('v1_turn_1');
  });

  it('run：非 flash-lite 遇 503 且未输出文本时自动回退一次到 gemini-3.5-flash-lite', async () => {
    const modelsTried: string[] = [];
    const levelsTried: string[] = [];
    const client: GeminiClientLike = {
      interactions: {
        async create(params) {
          modelsTried.push(params.model);
          levelsTried.push(params.generation_config.thinking_level);
          if (modelsTried.length === 1) {
            const err = new Error('503 service_unavailable: high demand');
            throw err;
          }
          return streamOf([
            { event_type: 'step.delta', delta: { type: 'text', text: '{"bucketId":"default","nextStep":"已回退成功","citations":[],"quickReplies":[]}' } },
            { event_type: 'interaction.completed', interaction: { id: 'v1_fallback' } },
          ]);
        },
      },
    };
    const runner = new GeminiDirectRunner(
      makeDirectory({
        settings: ['agent-default-model:', '  provider: google', '  model: gemini-helium', ''].join('\n'),
        credentials: 'GEMINI_API_KEY=g-secret\n',
      }),
      (() => client) as GeminiClientFactory,
    );

    const res = await runner.run({ prompt: 'hi', responseSchema: SITE_TOOLS_RESPONSE_SCHEMA });
    expect(modelsTried).toEqual(['gemini-helium', FALLBACK_GEMINI_MODEL]);
    expect(levelsTried).toEqual(['low', 'minimal']);
    expect(res.fallbackUsed).toBe(true);
    expect(res.model).toBe(FALLBACK_GEMINI_MODEL);
    expect(res.sessionId).toBe('v1_fallback');
  });

  it('run：已输出部分文本后遇 503 不回退，避免重复拼装；超时抛 runner-timeout；abort 抛 runner-aborted', async () => {
    let calls = 0;
    const partialClient: GeminiClientLike = {
      interactions: {
        async create() {
          calls += 1;
          return (async function* () {
            yield { event_type: 'step.delta', delta: { type: 'text', text: '{"answer":"半' } };
            throw Object.assign(new Error('high demand'), { status: 503 });
          })();
        },
      },
    };
    const partialRunner = new GeminiDirectRunner(
      makeDirectory({
        settings: ['agent-default-model:', '  provider: google', '  model: gemini-4-hydrogen', ''].join('\n'),
        credentials: 'GEMINI_API_KEY=g-secret\n',
      }),
      (() => partialClient) as GeminiClientFactory,
    );
    await expect(partialRunner.run({ prompt: 'hi', responseSchema: ASSISTANT_RESPONSE_SCHEMA })).rejects.toThrow(/high demand/);
    expect(calls).toBe(1);

    const slowClient: GeminiClientLike = {
      interactions: {
        async create(_params, opts) {
          return new Promise<AsyncIterable<GeminiInteractionStreamEvent>>((_resolve, reject) => {
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        },
      },
    };
    const slowRunner = new GeminiDirectRunner(
      makeDirectory({ credentials: 'GEMINI_API_KEY=g-secret\n' }),
      (() => slowClient) as GeminiClientFactory,
    );
    await expect(
      slowRunner.run({ prompt: 'hi', responseSchema: ASSISTANT_RESPONSE_SCHEMA, timeoutMs: 30 }),
    ).rejects.toThrow('runner-timeout');

    const ac = new AbortController();
    ac.abort();
    await expect(
      slowRunner.run({ prompt: 'hi', responseSchema: ASSISTANT_RESPONSE_SCHEMA, signal: ac.signal }),
    ).rejects.toThrow('runner-aborted');
  });

  it('runAgent：SDK 多跳工具调用累计 usage、最后一跳移除 tools 并回调 onStatus', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const client: GeminiClientLike = {
      interactions: {
        async create(params) {
          calls.push(params as unknown as Record<string, unknown>);
          if (calls.length === 1) {
            return streamOf([
              { event_type: 'interaction.created', interaction: { id: 'v1_hop_1' } },
              {
                event_type: 'step.start',
                index: 0,
                step: { type: 'function_call', id: 'call_1', name: 'search_site', arguments: {} },
              },
              {
                event_type: 'step.delta',
                index: 0,
                delta: { type: 'arguments_delta', arguments: '{"query":"便携屏"}' },
              },
              { event_type: 'step.stop', index: 0 },
              {
                event_type: 'interaction.completed',
                interaction: {
                  id: 'v1_hop_1',
                  status: 'requires_action',
                  usage: { total_input_tokens: 40, total_output_tokens: 15, total_cached_tokens: 0 },
                },
              },
            ]);
          }
          return streamOf([
            { event_type: 'step.delta', delta: { type: 'text', text: '京东 280 元便携屏是实测主力。' } },
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'v1_hop_2',
                status: 'completed',
                usage: { total_input_tokens: 60, total_output_tokens: 25, total_cached_tokens: 10 },
              },
            },
          ]);
        },
      },
    };
    const runner = new GeminiDirectRunner(
      makeDirectory({ credentials: 'GEMINI_API_KEY=g-secret\n' }),
      (() => client) as GeminiClientFactory,
    );
    const statuses: string[] = [];
    const deltas: string[] = [];
    const res = await runner.runAgent({
      systemInstruction: '你是 Walker 站内助手',
      prompt: '便携屏买哪个？',
      tools: [{ type: 'function', name: 'search_site', description: 'search', parameters: { type: 'object' } }],
      executeTool: async (name, args) => {
        expect(name).toBe('search_site');
        expect(args).toEqual({ query: '便携屏' });
        return { result: { hits: [{ slug: 'dora-gear', title: '我的生产力装备' }] } };
      },
      maxToolHops: 1,
      onStatus: (s) => statuses.push(s),
      onText: (t) => deltas.push(t),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.tools).toBeDefined();
    expect(calls[1]!.tools).toBeUndefined();
    expect(calls[1]!.previous_interaction_id).toBe('v1_hop_1');
    expect(calls[1]!.system_instruction).toBe('你是 Walker 站内助手');
    expect(statuses).toEqual(['正在检索站内笔记「便携屏」…']);
    expect(deltas.join('')).toBe('京东 280 元便携屏是实测主力。');
    expect(res.sessionId).toBe('v1_hop_2');
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 40, cacheReadTokens: 10 });
    expect(res.toolTrace).toHaveLength(1);
  });

  it('runAgent：CLI 续跳不传 --stdin 且通过 --body 传 function_result', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-gemini-agent-cli-'));
    tempDirs.push(dir);
    const mockCli = path.join(dir, 'mock-agent-cli.mjs');
    const logPath = path.join(dir, 'invocations.jsonl');
    fs.writeFileSync(
      mockCli,
      `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const hasStdin = args.includes('--stdin');
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ hasStdin, args }) + '\\n');
if (hasStdin) {
  for (const e of [
    { data: { event_type: 'interaction.created', interaction: { id: 'v1_c_1' } } },
    { data: { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'call_x', name: 'get_profile', arguments: {} } } },
    { data: { event_type: 'step.stop', index: 0 } },
    { data: { event_type: 'interaction.completed', interaction: { id: 'v1_c_1', status: 'requires_action', usage: { total_input_tokens: 10, total_output_tokens: 5 } } } },
  ]) process.stdout.write(JSON.stringify(e) + '\\n');
} else {
  for (const e of [
    { data: { event_type: 'step.delta', delta: { type: 'text', text: 'Dora 是男生（他）。' } } },
    { data: { event_type: 'interaction.completed', interaction: { id: 'v1_c_2', status: 'completed', usage: { total_input_tokens: 20, total_output_tokens: 8 } } } },
  ]) process.stdout.write(JSON.stringify(e) + '\\n');
}
`,
      { mode: 0o755 },
    );

    const runner = new GeminiDirectRunner(
      makeDirectory({
        settings: ['agent-default-model:', '  provider: google', '  model: gemini-3.5-flash-lite', ''].join('\n'),
      }),
      undefined,
      mockCli,
    );
    const res = await runner.runAgent({
      systemInstruction: 'sys',
      prompt: 'dora 是男生吗',
      tools: [{ type: 'function', name: 'get_profile', description: 'profile', parameters: { type: 'object' } }],
      executeTool: async () => ({ result: { pronoun: '他', gender: '男' } }),
    });

    const lines = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { hasStdin: boolean; args: string[] });
    expect(lines).toHaveLength(2);
    expect(lines[0]!.hasStdin).toBe(true);
    expect(lines[1]!.hasStdin).toBe(false);
    const bodyArg = JSON.parse(lines[1]!.args[lines[1]!.args.indexOf('--body') + 1]!) as {
      input?: Array<{ type: string; call_id: string }>;
    };
    expect(bodyArg.input?.[0]?.type).toBe('function_result');
    expect(bodyArg.input?.[0]?.call_id).toBe('call_x');
    expect(res.output).toBe('Dora 是男生（他）。');
  });
});
