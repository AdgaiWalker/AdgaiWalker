/**
 * GeminiDirectRunner — 官方 @google/genai (v1 Interactions API) 直连运行器。
 *
 * 适用范围：当 `defaultProvider === 'google'`（或尚未指定默认提供方）且存在可用
 * Gemini API Key（优先读 `credentials.env`，回落环境变量 `GEMINI_API_KEY` / `GOOGLE_API_KEY`）时，
 * `/tools` 与文章底部助手直接走 Gemini Interactions API：
 * - 原生 `response_format` JSON Schema 结构化输出
 * - 原生 SSE 流式增量（`step.delta` text）
 * - `previous_interaction_id` 多轮续接（仅限 `v1_*` 交互 ID）
 * - `503` / 高负载错误在尚未发出任何文本前自动回退一次至 `gemini-3.5-flash-lite`
 * - 不触碰 dsh 串行队列或常驻子进程
 */
import { GoogleGenAI } from '@google/genai';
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

export interface GeminiDirectTarget {
  model: string;
  apiKey: string;
  baseUrl?: string;
}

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

export type GeminiClientFactory = (target: GeminiDirectTarget) => GeminiClientLike;

function defaultClientFactory(target: GeminiDirectTarget): GeminiClientLike {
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

@Injectable()
export class GeminiDirectRunner {
  private readonly directory: FsModelDirectory;
  private readonly clientFactory: GeminiClientFactory;
  private cachedClient: { key: string; client: GeminiClientLike } | null = null;

  constructor(
    @Optional() @Inject(FsModelDirectory) directory?: FsModelDirectory | null,
    clientFactory: GeminiClientFactory = defaultClientFactory,
  ) {
    this.directory = directory ?? new FsModelDirectory();
    this.clientFactory = clientFactory;
  }

  resolveTarget(): GeminiDirectTarget | null {
    const snapshot = this.directory.snapshot();
    const defaultProvider = snapshot.defaultProvider;
    if (defaultProvider && defaultProvider !== 'google') return null;

    const googleProvider = snapshot.providers.find((provider) => provider.id === 'google');
    const apiKeyRef = googleProvider?.apiKeyRef ?? 'GEMINI_API_KEY';
    const apiKey =
      this.directory.credentialValue(apiKeyRef)?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      '';
    if (!apiKey) return null;

    const model =
      (defaultProvider === 'google' ? snapshot.defaultModel : null)?.trim() ||
      googleProvider?.models[0]?.id?.trim() ||
      DEFAULT_GEMINI_MODEL;
    const baseUrl = normalizeCustomBaseUrl(googleProvider?.baseURL);

    return {
      model,
      apiKey,
      ...(baseUrl ? { baseUrl } : {}),
    };
  }

  isActive(): boolean {
    return this.resolveTarget() !== null;
  }

  private getClient(target: GeminiDirectTarget): GeminiClientLike {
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
    const client = this.getClient(target);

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

        const stream = await client.interactions.create(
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
        );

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
