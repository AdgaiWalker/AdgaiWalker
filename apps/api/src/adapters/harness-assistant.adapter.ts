/**
 * Harness 助手适配器 — 经 ResidentDshBroker 驱动全站唯一的公用常驻 dsh runtime（stdio JSON-RPC）。
 * 红线执行：
 * - AI_ENABLED≠true 直接走规则兜底（AI 可关，回答仍非空）
 * - 单飞并发（全局唯一队列）：与 /intake 共享常驻 runtime 实例，绝不并发拉起第二套 dsh
 * - 15s 超时：弃结果走兜底，连续两次超时才关闭僵死 runtime，下一问自动重拉
 * - 输出必须过 parseAssistantOutput（citations ⊆ citable，fail-closed）
 */
import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  extractStreamedAnswer,
  diagnoseAssistantOutput,
  type AssistantRunResult,
  type DegradeReason,
} from '@walker/shared/assistant';
import type { AppConfigPort } from '../config/config.port';
import type {
  AssistantAskInput,
  AssistantRunnerPort,
} from '../ports/assistant-runner.port';
import type { SiteContentFullEntry, FsSiteContentIndex } from './fs-site-content-index';
import {
  createIncrementalFieldEmitter,
  raceRuntimeCall,
  SerialQueueFullError,
} from '../runtime/harness-execution';
import {
  ResidentDshBroker,
  type HarnessRuntimeFactory,
  type HarnessRuntimeLike,
} from '../runtime/resident-dsh-broker';
import { readNotificationUsage, textDelta } from './harness-protocol';
import { FsModelDirectory } from './fs-model-directory';
import { ASSISTANT_RESPONSE_SCHEMA, GeminiDirectRunner } from './gemini-direct.runner';
import { buildFirstTurnPrompt } from './assistant-prompt';
export { buildFirstTurnPrompt } from './assistant-prompt';
export type { HarnessRuntimeFactory, HarnessRuntimeLike };

/**
 * 访客同步等待预算（默认 15s，保访客体验）。
 * harness 冷启动（spawn + 初始化 + 首 token）可能超此值 —— 站主自用场景
 * 可用 `WALKER_ASSISTANT_ASK_TIMEOUT_MS` 调大；低于 1s 的配置视为笔误，仍用默认。
 */
export const ASSISTANT_ASK_TIMEOUT_MS = (() => {
  const parsed = Number(process.env.WALKER_ASSISTANT_ASK_TIMEOUT_MS?.trim());
  return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : 30_000;
})();

/** 排队容量：单飞锁下等待的后来者超过此数直接规则兜底，不让访客无限排队 */
export const ASSISTANT_MAX_QUEUE_WAITERS = 3;

@Injectable()
export class HarnessAssistantAdapter
  implements AssistantRunnerPort, OnModuleDestroy
{
  private readonly broker: ResidentDshBroker;
  private readonly ownsBroker: boolean;
  /** 连续 timeout 次数：≥2 才认定实例僵死并重建（第一次可能是冷启动慢） */
  private timeoutStreak = 0;

  constructor(
    private readonly config: AppConfigPort,
    private readonly index: FsSiteContentIndex,
    private readonly fallback: AssistantRunnerPort,
    runtimeFactoryOrBroker: HarnessRuntimeFactory | ResidentDshBroker | null = null,
    private readonly timeoutMs: number = ASSISTANT_ASK_TIMEOUT_MS,
    @Optional() modelDirectory?: FsModelDirectory | null,
    @Optional() private readonly gemini?: GeminiDirectRunner | null,
  ) {
    if (runtimeFactoryOrBroker instanceof ResidentDshBroker) {
      this.broker = runtimeFactoryOrBroker;
      this.ownsBroker = false;
    } else {
      this.broker = new ResidentDshBroker(
        runtimeFactoryOrBroker,
        modelDirectory ?? new FsModelDirectory(),
      );
      this.ownsBroker = true;
    }
  }

  async ask(input: AssistantAskInput): Promise<AssistantRunResult> {
    return this.runGuarded(input, undefined);
  }

  /**
   * 流式变体：text-delta 增量回调 onText（跳过 reasoning），终值仍走完整校验。
   * AI 关 / 无 runtime / 异常 → 非流式兜底（回调一次整体文本，保持前端契约统一）。
   */
  async askStream(
    input: AssistantAskInput,
    onText: (delta: string) => void,
  ): Promise<AssistantRunResult> {
    return this.runGuarded(input, onText);
  }

  private async runGuarded(
    input: AssistantAskInput,
    onText?: (delta: string) => void,
  ): Promise<AssistantRunResult> {
    if (!this.config.isAiEnabled()) return this.fallbackWith(input, 'ai-disabled');
    if (this.gemini?.isActive()) return this.runGeminiDirect(input, onText);

    try {
      return await this.broker.run(async (runtime, { enqueuedAt, lockedAt, waitMs }) => {
        const remainingMs = this.timeoutMs - waitMs;
        if (remainingMs <= 0) return this.fallbackWith(input, 'queue-deadline');
        if (input.signal?.aborted) return this.fallbackWith(input, 'client-abort');

        let tokensIn = 0;
        let tokensOut = 0;
        let cacheReadTokens = 0;
        let firstChunkMs: number | undefined;

        try {
          let entries: readonly SiteContentFullEntry[] = input.citableEntries ?? [];
          if (!input.citableEntries) {
            try {
              entries = await this.index.loadCitableFull();
            } catch {
              entries = [];
            }
          }
          const citableSlugs = new Set(entries.map((e) => e.slug));
          const prompt = input.sessionId
            ? input.text
            : buildFirstTurnPrompt(entries, input.text, undefined, { focusSlug: input.focusSlug });

          const emitAnswerDelta = onText
            ? createIncrementalFieldEmitter(extractStreamedAnswer, onText)
            : null;
          const onNotification = (raw: unknown) => {
            const delta = textDelta(raw);
            if (delta) {
              if (firstChunkMs === undefined) firstChunkMs = Date.now() - lockedAt;
              emitAnswerDelta?.(delta);
            }
            const usage = readNotificationUsage(raw);
            if (usage) {
              tokensIn += usage.inputTokens;
              tokensOut += usage.outputTokens;
              cacheReadTokens += usage.cacheReadTokens ?? 0;
            }
          };

          const runPromise = runtime.run(prompt, {
            sessionId: input.sessionId ?? undefined,
            onNotification,
          });
          const raced = await raceRuntimeCall(runPromise, remainingMs, input.signal);
          if (raced.status !== 'ok') {
            // 超时保留一次以规避冷启动杀实例死循环，连续两次超时才丢弃；abort 不计入且保留 runtime。
            const reason: DegradeReason = raced.status === 'aborted' ? 'client-abort' : 'timeout';
            if (reason === 'timeout') this.timeoutStreak += 1;
            const dropping = reason === 'timeout' && this.timeoutStreak >= 2;
            console.error(
              `[assistant] 降级(${reason})：queued=${Date.now() - enqueuedAt}ms budget=${remainingMs}ms` +
                (dropping ? '（连续超时，丢弃实例）' : '（runtime 保留供复用）'),
            );
            if (dropping) {
              this.timeoutStreak = 0;
              this.dropRuntime();
            }
            return this.fallbackWith(input, reason);
          }

          const timed = raced.value;
          const diagnosis = diagnoseAssistantOutput(timed.finalResponse, citableSlugs);
          if (diagnosis.ok) this.timeoutStreak = 0;
          if (!diagnosis.ok) {
            console.error(
              `[assistant] 降级(bad-output)：${diagnosis.reason} · 原始输出前 200 字：${diagnosis.preview}`,
            );
            return this.fallbackWith(input, 'bad-output');
          }
          const parsed = diagnosis.value;
          return {
            answer: parsed.answer,
            citations: parsed.citations,
            sessionId: timed.sessionId,
            aiUsedFlag: true,
            elapsedMs: Date.now() - enqueuedAt,
            usage: { inputTokens: tokensIn, outputTokens: tokensOut, cacheReadTokens },
            firstChunkMs,
            queueWaitMs: waitMs,
            degradeReason: null,
          };
        } catch (error) {
          console.error('[assistant] 降级(runtime)：', error instanceof Error ? error.message : error);
          this.dropRuntime();
          return this.fallbackWith(input, 'runtime-error');
        }
      }, { maxWaiters: ASSISTANT_MAX_QUEUE_WAITERS });
    } catch (error) {
      if (error instanceof SerialQueueFullError) {
        return this.fallbackWith(input, 'queue-full');
      }
      throw error;
    }
  }

  private async runGeminiDirect(
    input: AssistantAskInput,
    onText?: (delta: string) => void,
  ): Promise<AssistantRunResult> {
    if (input.signal?.aborted) return this.fallbackWith(input, 'client-abort');
    let entries: readonly SiteContentFullEntry[] = input.citableEntries ?? [];
    if (!input.citableEntries) {
      try {
        entries = await this.index.loadCitableFull();
      } catch {
        entries = [];
      }
    }
    const citableSlugs = new Set(entries.map((e) => e.slug));
    const resumingGemini = Boolean(input.sessionId && input.sessionId.startsWith('v1_'));
    const prompt = resumingGemini
      ? input.text
      : buildFirstTurnPrompt(entries, input.text, undefined, { focusSlug: input.focusSlug });
    const emitAnswerDelta = onText
      ? createIncrementalFieldEmitter(extractStreamedAnswer, onText)
      : undefined;

    try {
      const run = await this.gemini!.run({
        prompt,
        responseSchema: ASSISTANT_RESPONSE_SCHEMA,
        timeoutMs: this.timeoutMs,
        sessionId: input.sessionId,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(emitAnswerDelta ? { onText: emitAnswerDelta } : {}),
      });
      const diagnosis = diagnoseAssistantOutput(run.output, citableSlugs);
      if (!diagnosis.ok) {
        console.error(
          `[assistant] Gemini 降级(bad-output)：${diagnosis.reason} · 原始输出前 200 字：${diagnosis.preview}`,
        );
        return this.fallbackWith(input, 'bad-output');
      }
      return {
        answer: diagnosis.value.answer,
        citations: diagnosis.value.citations,
        sessionId: run.sessionId ?? input.sessionId ?? 'gemini-session',
        aiUsedFlag: true,
        elapsedMs: run.elapsedMs,
        usage: run.usage,
        ...(run.firstChunkMs !== undefined ? { firstChunkMs: run.firstChunkMs } : {}),
        queueWaitMs: 0,
        degradeReason: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason: DegradeReason = input.signal?.aborted
        ? 'client-abort'
        : /timeout|timed out|abort/i.test(message)
          ? 'timeout'
          : 'runtime-error';
      if (!input.signal?.aborted) {
        console.error(`[assistant] Gemini 降级(${reason})：`, message);
      }
      return this.fallbackWith(input, reason);
    }
  }

  /** 降级统一出口：给规则兜底结果补上原因（rule adapter 保持纯净，不感知观测） */
  private async fallbackWith(
    input: AssistantAskInput,
    reason: DegradeReason,
  ): Promise<AssistantRunResult> {
    const result = await this.fallback.ask(input);
    return { ...result, degradeReason: reason };
  }

  private dropRuntime() {
    void this.broker.drop();
  }

  async onModuleDestroy() {
    if (this.ownsBroker) {
      await this.broker.drop();
    }
  }
}
