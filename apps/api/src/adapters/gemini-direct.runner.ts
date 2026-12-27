/**
 * GeminiDirectRunner — 官方 @google/genai (v1 Interactions API) 直连运行器。
 *
 * 适用范围：
 * 1. Primary (SDK)：当 `defaultProvider === 'google'`（或尚未指定默认提供方）且存在可用
 *    Gemini API Key（优先读 `credentials.env`，回落环境变量 `GEMINI_API_KEY` / `GOOGLE_API_KEY`）时，
 *    直接通过 `@google/genai` 调用 Gemini Interactions API。
 * 2. Local CLI fallback：仅当显式配置 `defaultProvider === 'google'` 且无明文 Key 时，
 *    在非测试环境下通过本机已授权的 `gemini-api` CLI 子进程流式调用（绝不读取系统钥匙串）。
 *
 * 共同保障：
 * - 原生 `response_format` JSON Schema 结构化输出
 * - 原生 SSE / NDJSON 流式增量（`step.delta` text）
 * - `previous_interaction_id` 多轮续接（仅限 `v1_*` 交互 ID）
 * - `503` / 高负载错误在尚未发出任何文本前自动回退一次至 `gemini-3.5-flash-lite`
 * - 不触碰 dsh 串行队列或常驻子进程
 */
import { GoogleGenAI } from '@google/genai';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AssistantTokenUsage } from '@walker/shared/assistant';
import { FsModelDirectory } from './fs-model-directory';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_GEMINI_TIMEOUT_MS = 30_000;

export const SITE_TOOLS_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    bucketId: {
      type: 'string',
      enum: ['learn-ai', 'writing', 'coding', 'form', 'productivity', 'default'],
    },
    nextStep: { type: 'string' },
    citations: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 3,
    },
    quickReplies: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 3,
    },
  },
  required: ['bucketId', 'nextStep', 'citations', 'quickReplies'],
};

export const ASSISTANT_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    citations: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 3,
    },
  },
  required: ['answer', 'citations'],
};

/**
 * Gemini 型号支持的最低思考等级不同：
 * `flash-lite` 支持 `minimal`（最低延迟），其余型号（如 `gemini-4-hydrogen` / `gemini-helium`）
 * 传 `minimal` 会返回 HTTP 400，统一使用 `low`。
 */
export function thinkingLevelForGeminiModel(model: string): 'minimal' | 'low' {
  return /flash-lite/i.test(model) ? 'minimal' : 'low';
}

export type GeminiDirectTarget =
  | {
      transport: 'sdk';
      model: string;
      apiKey: string;
      baseUrl?: string;
    }
  | {
      transport: 'cli';
      model: string;
      cliBin: string;
    };

export interface GeminiDirectRunInput {
  prompt: string;
  responseSchema: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  sessionId?: string | null;
  onText?: (delta: string) => void;
}

export interface GeminiDirectRunResult {
  output: string;
  sessionId: string | null;
  elapsedMs: number;
  usage: AssistantTokenUsage;
  firstChunkMs?: number;
  model: string;
  fallbackUsed: boolean;
}

export interface GeminiInteractionStreamEvent {
  event_type: string;
  delta?: { type?: string; text?: string };
  interaction?: {
    id?: string;
    usage?: {
      total_input_tokens?: number;
      total_output_tokens?: number;
      total_cached_tokens?: number;
    };
  };
}

export interface GeminiClientLike {
  interactions: {
    create(
      params: {
        model: string;
        input: string;
        stream: true;
        store: true;
        generation_config: { thinking_level: 'minimal' | 'low' };
        response_format: {
          type: 'text';
          mime_type: 'application/json';
          schema: Record<string, unknown>;
        };
        previous_interaction_id?: string;
      },
      options?: { signal?: AbortSignal; timeout_ms?: number },
    ): Promise<AsyncIterable<GeminiInteractionStreamEvent>>;
  };
}

export type GeminiClientFactory = (
  target: Extract<GeminiDirectTarget, { transport: 'sdk' }>,
) => GeminiClientLike;

function defaultClientFactory(
  target: Extract<GeminiDirectTarget, { transport: 'sdk' }>,
): GeminiClientLike {
  return new GoogleGenAI({
    apiKey: target.apiKey,
    ...(target.baseUrl ? { httpOptions: { baseUrl: target.baseUrl } } : {}),
  }) as unknown as GeminiClientLike;
}

function isTransientHighDemandError(error: unknown): boolean {
  const status =
    (typeof error === 'object' && error !== null && 'status' in error && Number((error as { status?: unknown }).status)) ||
    (typeof error === 'object' && error !== null && 'statusCode' in error && Number((error as { statusCode?: unknown }).statusCode)) ||
    0;
  if (status === 503) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b503\b|service_unavailable|high demand|overloaded|temporarily unavailable/i.test(message);
}

function normalizeCustomBaseUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === DEFAULT_GEMINI_BASE_URL) return undefined;
  return trimmed;
}

function isExecutableFile(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findGeminiCliBin(cliBinOverride?: string | null): string | null {
  if (cliBinOverride !== undefined) {
    if (!cliBinOverride || cliBinOverride === 'off') return null;
    return isExecutableFile(cliBinOverride) ? cliBinOverride : null;
  }
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return null;
  const envBin = process.env.GEMINI_API_CLI_BIN?.trim();
  if (envBin === 'off') return null;
  const candidates = [
    ...(envBin ? [envBin] : []),
    path.join(os.homedir(), '.local', 'bin', 'gemini-api'),
    '/opt/homebrew/bin/gemini-api',
    '/usr/local/bin/gemini-api',
  ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function parseCliNdjsonLine(line: string): GeminiInteractionStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed[0] !== '{') return null;
  try {
    const parsed = JSON.parse(trimmed) as { data?: unknown; event_type?: unknown };
    const event = (parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed) as GeminiInteractionStreamEvent;
    return typeof event?.event_type === 'string' ? event : null;
  } catch {
    return null;
  }
}

function streamFromCli(
  cliBin: string,
  params: {
    model: string;
    prompt: string;
    responseSchema: Record<string, unknown>;
    resumingId?: string;
    signal: AbortSignal;
  },
): AsyncIterable<GeminiInteractionStreamEvent> {
  const body = {
    generation_config: { thinking_level: thinkingLevelForGeminiModel(params.model) },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: params.responseSchema,
    },
    store: true,
  };
  const args = [
    'generate',
    '-m',
    params.model,
    '--stdin',
    '-o',
    'json',
    '--body',
    JSON.stringify(body),
    ...(params.resumingId ? ['--previous-interaction-id', params.resumingId] : []),
  ];

  return {
    async *[Symbol.asyncIterator]() {
      const child = spawn(cliBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      const queue: GeminiInteractionStreamEvent[] = [];
      let stderr = '';
      let buffer = '';
      let done = false;
      let failure: Error | null = null;
      let notify: (() => void) | null = null;
      const wake = () => {
        if (notify) {
          const fn = notify;
          notify = null;
          fn();
        }
      };

      const onAbort = () => {
        if (!child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {}
        }
      };
      if (params.signal.aborted) {
        onAbort();
        throw new Error('aborted');
      }
      params.signal.addEventListener('abort', onAbort, { once: true });

      const pushLine = (line: string) => {
        const event = parseCliNdjsonLine(line);
        if (event) {
          queue.push(event);
          wake();
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          pushLine(buffer.slice(0, newlineIdx));
          buffer = buffer.slice(newlineIdx + 1);
          newlineIdx = buffer.indexOf('\n');
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        if (stderr.length < 1_000) stderr += chunk;
      });

      child.on('error', (error) => {
        failure = error instanceof Error ? error : new Error(String(error));
        done = true;
        wake();
      });

      child.on('close', (code) => {
        if (buffer.trim()) {
          pushLine(buffer);
          buffer = '';
        }
        if (params.signal.aborted) {
          failure = new Error('aborted');
        } else if (code !== 0) {
          const detail = stderr.trim().slice(0, 300) || `exit code ${code}`;
          failure = new Error(`gemini-api CLI failed: ${detail}`);
        }
        done = true;
        wake();
      });

      child.stdin.on('error', () => {});
      child.stdin.end(params.prompt, 'utf8');

      try {
        while (true) {
          while (queue.length > 0) {
            yield queue.shift()!;
          }
          if (done) break;
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        }
        if (failure) throw failure;
      } finally {
        params.signal.removeEventListener('abort', onAbort);
        if (!done && !child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {}
        }
      }
    },
  };
}

@Injectable()
export class GeminiDirectRunner {
  private readonly directory: FsModelDirectory;
  private readonly clientFactory: GeminiClientFactory;
  private readonly cliBinOverride: string | null | undefined;
  private cachedClient: { key: string; client: GeminiClientLike } | null = null;

  constructor(
    @Optional() @Inject(FsModelDirectory) directory?: FsModelDirectory | null,
    clientFactory: GeminiClientFactory = defaultClientFactory,
    cliBinOverride?: string | null,
  ) {
    this.directory = directory ?? new FsModelDirectory();
    this.clientFactory = clientFactory;
    this.cliBinOverride = cliBinOverride;
  }

  resolveTarget(): GeminiDirectTarget | null {
    const snapshot = this.directory.snapshot();
    const defaultProvider = snapshot.defaultProvider;
    if (defaultProvider && defaultProvider !== 'google') return null;

    const googleProvider = snapshot.providers.find((provider) => provider.id === 'google');
    const model =
      (defaultProvider === 'google' ? snapshot.defaultModel : null)?.trim() ||
      googleProvider?.models[0]?.id?.trim() ||
      DEFAULT_GEMINI_MODEL;

    const apiKeyRef = googleProvider?.apiKeyRef ?? 'GEMINI_API_KEY';
    const apiKey =
      this.directory.credentialValue(apiKeyRef)?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      '';
    if (apiKey) {
      const baseUrl = normalizeCustomBaseUrl(googleProvider?.baseURL);
      return {
        transport: 'sdk',
        model,
        apiKey,
        ...(baseUrl ? { baseUrl } : {}),
      };
    }

    if (defaultProvider === 'google') {
      const cliBin = findGeminiCliBin(this.cliBinOverride);
      if (cliBin) {
        return {
          transport: 'cli',
          model,
          cliBin,
        };
      }
    }

    return null;
  }

  isActive(): boolean {
    return this.resolveTarget() !== null;
  }

  private getClient(target: Extract<GeminiDirectTarget, { transport: 'sdk' }>): GeminiClientLike {
    const key = `${target.apiKey}\n${target.baseUrl ?? ''}`;
    if (this.cachedClient?.key === key) return this.cachedClient.client;
    const client = this.clientFactory(target);
    this.cachedClient = { key, client };
    return client;
  }

  async run(input: GeminiDirectRunInput): Promise<GeminiDirectRunResult> {
    const target = this.resolveTarget();
    if (!target) throw new Error('gemini-not-configured');

    const startedAt = Date.now();
    const timeoutMs = input.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
    const sdkClient = target.transport === 'sdk' ? this.getClient(target) : null;

    let emittedAnyText = false;
    const attempt = async (model: string, fallbackUsed: boolean): Promise<GeminiDirectRunResult> => {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onCallerAbort = () => controller.abort();
      if (input.signal) {
        if (input.signal.aborted) {
          clearTimeout(timer);
          throw new Error('runner-aborted');
        }
        input.signal.addEventListener('abort', onCallerAbort, { once: true });
      }

      const elapsedBefore = Date.now() - startedAt;
      const remainingMs = Math.max(1, timeoutMs - elapsedBefore);
      const resumingId =
        input.sessionId && input.sessionId.startsWith('v1_') ? input.sessionId : undefined;

      try {
        let fullText = '';
        let sessionId: string | null = resumingId ?? null;
        let firstChunkMs: number | undefined;
        let usage: AssistantTokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };

        const stream =
          target.transport === 'sdk'
            ? await sdkClient!.interactions.create(
                {
                  model,
                  input: input.prompt,
                  stream: true,
                  store: true,
                  generation_config: { thinking_level: thinkingLevelForGeminiModel(model) },
                  response_format: {
                    type: 'text',
                    mime_type: 'application/json',
                    schema: input.responseSchema,
                  },
                  ...(resumingId ? { previous_interaction_id: resumingId } : {}),
                },
                { signal: controller.signal, timeout_ms: remainingMs },
              )
            : streamFromCli(target.cliBin, {
                model,
                prompt: input.prompt,
                responseSchema: input.responseSchema,
                resumingId,
                signal: controller.signal,
              });

        for await (const event of stream) {
          if (controller.signal.aborted) {
            throw new Error(timedOut ? 'runner-timeout' : 'runner-aborted');
          }
          if (event.event_type === 'interaction.created' && event.interaction?.id) {
            sessionId = event.interaction.id;
          } else if (
            event.event_type === 'step.delta' &&
            event.delta?.type === 'text' &&
            typeof event.delta.text === 'string' &&
            event.delta.text.length > 0
          ) {
            if (firstChunkMs === undefined) firstChunkMs = Date.now() - startedAt;
            emittedAnyText = true;
            fullText += event.delta.text;
            input.onText?.(event.delta.text);
          } else if (event.event_type === 'interaction.completed') {
            if (event.interaction?.id) sessionId = event.interaction.id;
            const rawUsage = event.interaction?.usage;
            if (rawUsage) {
              usage = {
                inputTokens: rawUsage.total_input_tokens ?? 0,
                outputTokens: rawUsage.total_output_tokens ?? 0,
                cacheReadTokens: rawUsage.total_cached_tokens ?? 0,
              };
            }
          }
        }

        return {
          output: fullText,
          sessionId,
          elapsedMs: Date.now() - startedAt,
          usage,
          ...(firstChunkMs !== undefined ? { firstChunkMs } : {}),
          model,
          fallbackUsed,
        };
      } catch (error) {
        if (timedOut) throw new Error('runner-timeout');
        if (input.signal?.aborted) throw new Error('runner-aborted');
        throw error;
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onCallerAbort);
      }
    };

    try {
      return await attempt(target.model, false);
    } catch (error) {
      if (
        !emittedAnyText &&
        !input.signal?.aborted &&
        target.model !== FALLBACK_GEMINI_MODEL &&
        isTransientHighDemandError(error)
      ) {
        return attempt(FALLBACK_GEMINI_MODEL, true);
      }
      throw error;
    }
  }
}
