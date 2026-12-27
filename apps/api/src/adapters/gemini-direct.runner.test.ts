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
    expect(implicit.resolveTarget()).toEqual({ model: DEFAULT_GEMINI_MODEL, apiKey: 'g-secret' });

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
      model: 'gemini-helium',
      apiKey: 'env-google-key',
      baseUrl: 'https://proxy.example.com',
    });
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
});
