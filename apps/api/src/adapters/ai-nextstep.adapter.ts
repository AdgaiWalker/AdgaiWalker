/**
 * AI 提问台策略 — 与文章页助手共享 Walker 站内助手人设、全文检索上下文与可引用约束。
 * 红线执行：
 * - AI_ENABLED≠true 直接走规则版并带 degradeReason='ai-disabled'
 * - runner 超时/异常/输出不合契约 → 规则兜底，aiUsedFlag=false 并如实带 degradeReason
 * - citations / suggestedSlug 只来自已核验公开快照（readable+citable+非 deny）
 */
import { Injectable } from '@nestjs/common';
import {
  extractStreamedAnswer,
  extractStreamedNextStep,
  parseAiNextStepOutput,
  type DegradeReason,
} from '@walker/shared/assistant';
import type { AppConfigPort } from '../config/config.port';
import { createIncrementalFieldEmitter } from '../runtime/harness-execution';
import { buildSiteToolsPrompt } from './assistant-prompt';
import { DshAgentRunner } from './dsh-agent.runner';
import { GeminiDirectRunner, SITE_TOOLS_RESPONSE_SCHEMA } from './gemini-direct.runner';
import {
  type NextStepOptions,
  type NextStepResult,
  type NextStepStrategyPort,
} from '../ports/nextstep.port';
import { FsSiteContentIndex, type SiteContentFullEntry } from './fs-site-content-index';
import { RuleNextStepAdapter } from './rule-nextstep.adapter';

/** 访客同步等待预算（默认 30s，支持环境变量 WALKER_ASSISTANT_ASK_TIMEOUT_MS 调整）。 */
export const AI_NEXT_STEP_TIMEOUT_MS = (() => {
  const parsed = Number(process.env.WALKER_ASSISTANT_ASK_TIMEOUT_MS?.trim());
  return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : 30_000;
})();

export function buildAiNextStepPrompt(
  body: string,
  entries: readonly SiteContentFullEntry[],
  history?: Array<{ role: 'user' | 'assistant'; text: string }>,
): string {
  return buildSiteToolsPrompt(entries, body, history);
}

@Injectable()
export class AiNextStepAdapter implements NextStepStrategyPort {
  constructor(
    private readonly config: AppConfigPort,
    private readonly runner: DshAgentRunner,
    private readonly index: FsSiteContentIndex,
    private readonly fallback: NextStepStrategyPort = new RuleNextStepAdapter(),
    private readonly timeoutMs: number = AI_NEXT_STEP_TIMEOUT_MS,
    private readonly gemini?: GeminiDirectRunner | null,
  ) {}

  private async fallbackWith(
    body: string,
    options: NextStepOptions | undefined,
    reason: DegradeReason,
    startedAt: number,
  ): Promise<NextStepResult> {
    const base = await this.fallback.generate(body, options);
    return {
      ...base,
      aiUsedFlag: false,
      citations: [],
      degradeReason: reason,
      elapsedMs: Date.now() - startedAt,
      firstChunkMs: null,
      model: 'rule',
      tokensIn: 0,
      tokensOut: 0,
    };
  }

  async generate(body: string, options?: NextStepOptions): Promise<NextStepResult> {
    const startedAt = Date.now();
    if (options?.signal?.aborted) {
      throw new Error('runner-aborted');
    }
    if (!this.config.isAiEnabled()) {
      return this.fallbackWith(body, options, 'ai-disabled', startedAt);
    }
    // 索引不可用时带空包继续：通用建议仍可用，citations 自动置空
    let entries: SiteContentFullEntry[] = [];
    try {
      entries = await this.index.loadCitableFull();
    } catch {
      entries = [];
    }
    const citableSlugs = new Set(entries.map((e) => e.slug));
    const titleBySlug = new Map(entries.map((e) => [e.slug, e.title]));
    let firstChunkMs: number | null = null;
    const onDeltaWithTiming = options?.onNextStepDelta
      ? (delta: string) => {
          if (delta.length > 0 && firstChunkMs === null) {
            firstChunkMs = Date.now() - startedAt;
          }
          options.onNextStepDelta!(delta);
        }
      : undefined;
    const onText = onDeltaWithTiming
      ? createIncrementalFieldEmitter(
          (buf) => extractStreamedNextStep(buf) || extractStreamedAnswer(buf),
          onDeltaWithTiming,
        )
      : undefined;
    try {
      const prompt = buildSiteToolsPrompt(entries, body, options?.history);
      const useGemini = Boolean(this.gemini?.isActive());
      const run = useGemini
        ? await this.gemini!.run({
            prompt,
            responseSchema: SITE_TOOLS_RESPONSE_SCHEMA,
            timeoutMs: this.timeoutMs,
            sessionId: options?.sessionId,
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(onText ? { onText } : {}),
          })
        : await this.runner.run({
            prompt,
            cwd: process.cwd(),
            timeoutMs: this.timeoutMs,
            sessionId: options?.sessionId,
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(onText ? { onText } : {}),
          });
      if (options?.signal?.aborted) {
        throw new Error('runner-aborted');
      }
      const parsed = parseAiNextStepOutput(run.output, citableSlugs);
      if (!parsed) return this.fallbackWith(body, options, 'bad-output', startedAt);
      const citations = (parsed.citations ?? []).map(({ slug }) => ({
        slug,
        title: titleBySlug.get(slug) ?? slug,
      }));
      const primary = citations[0] ?? null;
      const geminiRun = useGemini
        ? (run as {
            model?: string;
            firstChunkMs?: number;
            usage?: { inputTokens?: number; outputTokens?: number };
          })
        : null;
      return {
        nextStep: parsed.nextStep,
        bucketId: parsed.bucketId,
        aiUsedFlag: true,
        suggestedSlug: primary?.slug ?? null,
        suggestedTitle: primary?.title ?? null,
        citations,
        degradeReason: null,
        sessionId: run.sessionId ?? options?.sessionId ?? null,
        quickReplies: parsed.quickReplies ?? [],
        elapsedMs: Date.now() - startedAt,
        firstChunkMs: firstChunkMs ?? geminiRun?.firstChunkMs ?? null,
        model: geminiRun?.model ?? null,
        tokensIn: geminiRun?.usage?.inputTokens ?? 0,
        tokensOut: geminiRun?.usage?.outputTokens ?? 0,
      };
    } catch (error) {
      if (options?.signal?.aborted) {
        throw error instanceof Error ? error : new Error('runner-aborted');
      }
      const message = error instanceof Error ? error.message : String(error);
      const reason: DegradeReason = /timeout|timed out|abort/i.test(message)
        ? 'timeout'
        : 'runtime-error';
      console.error(`[nextstep] AI 降级(${reason})：`, message);
      return this.fallbackWith(body, options, reason, startedAt);
    }
  }
}
