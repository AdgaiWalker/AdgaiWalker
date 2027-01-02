/**
 * AI 提问台策略 — 与文章页助手共享 Walker 站内助手人设、全文检索上下文与可引用约束。
 * 红线执行：
 * - AI_ENABLED≠true 直接走规则版并带 degradeReason='ai-disabled'
 * - runner 超时/异常/输出不合契约 → 规则兜底，aiUsedFlag=false 并如实带 degradeReason
 * - citations / suggestedSlug 只来自已核验公开快照（readable+citable+非 deny）
 */
import { Injectable } from '@nestjs/common';
import {
  createIntelligentUiStreamCompiler,
  evaluateIntakeGuard,
  extractStreamedAnswer,
  extractStreamedNextStep,
  parseAiNextStepOutput,
  SITE_OWNER_PROFILE,
  type DegradeReason,
} from '@walker/shared/assistant';
import type { AppConfigPort } from '../config/config.port';
import { createIncrementalFieldEmitter } from '../runtime/harness-execution';
import { buildSiteAgentSystemInstruction, buildSiteToolsPrompt } from './assistant-prompt';
import { DshAgentRunner } from './dsh-agent.runner';
import { FsPublicSnapshotRepository } from './fs-public-snapshot.repository';
import { GeminiDirectRunner, SITE_TOOLS_RESPONSE_SCHEMA } from './gemini-direct.runner';
import { OpenAiDirectRunner } from './openai-direct.runner';
import { PrismaIntakeBudgetAdapter } from './prisma-intake-budget.adapter';
import {
  type NextStepOptions,
  type NextStepResult,
  type NextStepStrategyPort,
} from '../ports/nextstep.port';
import { FsSiteContentIndex, type SiteContentFullEntry } from './fs-site-content-index';
import { RuleNextStepAdapter } from './rule-nextstep.adapter';
import {
  createSiteAgentToolExecutor,
  SITE_AGENT_TOOL_DECLARATIONS,
} from './site-agent.tools';

/** 访客同步等待预算（默认 30s，支持环境变量 WALKER_ASSISTANT_ASK_TIMEOUT_MS 调整）。 */
export const AI_NEXT_STEP_TIMEOUT_MS = (() => {
  const parsed = Number(process.env.WALKER_ASSISTANT_ASK_TIMEOUT_MS?.trim());
  return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : 30_000;
})();

const VALID_BUCKETS = new Set(['learn-ai', 'writing', 'coding', 'form', 'productivity', 'default']);

export function buildAiNextStepPrompt(
  body: string,
  entries: readonly SiteContentFullEntry[],
  history?: Array<{ role: 'user' | 'assistant'; text: string }>,
): string {
  return buildSiteToolsPrompt(entries, body, history);
}

function buildCatalogSummary(entries: readonly SiteContentFullEntry[]): string {
  return entries
    .slice(0, 40)
    .map((entry) => {
      const dateTag = entry.updated ? `[${entry.updated.slice(0, 10)}] ` : '';
      return `- ${entry.slug} | ${dateTag}《${entry.title}》 | ${entry.summary}`;
    })
    .join('\n');
}

function buildCompactProfileSummary(): string {
  const workLines = SITE_OWNER_PROFILE.work.map((w) => {
    const ref = w.link ? ` (${w.link})` : '';
    return `- ${w.name}${ref}：${w.story}`;
  });
  const projectLines = SITE_OWNER_PROFILE.projects.map((p) => {
    if (p.isPrivate) return `- ${p.name}（私有开发中，禁挂外链）：${p.story}`;
    const ref = p.slug ? ` (站内: ${p.slug}${p.link ? ` | ${p.link}` : ''})` : p.link ? ` (${p.link})` : '';
    return `- ${p.name}${ref}：${p.story}`;
  });
  return [
    `主线（2026-12）：数据留本地、控制权归用户；GitHub: https://github.com/AdgaiWalker；站点: https://www.iwalk.pro`,
    '工作室与站点：',
    ...workLines,
    '代表工具与项目：',
    ...projectLines,
  ].join('\n');
}

function buildAgentUserPrompt(
  question: string,
  history: NextStepOptions['history'],
  sessionId?: string,
): string {
  // 已续接 Gemini v1_* 会话时只发本轮问题
  if (sessionId && sessionId.startsWith('v1_')) return question;
  if (!history || history.length === 0) return question;
  const lines = ['前序对话记录：'];
  for (const item of history.slice(-6)) {
    const roleName = item.role === 'user' ? '访客' : '助手';
    const cleanText = (item.text || '').replace(/\s+/g, ' ').trim().slice(0, 260);
    if (cleanText) lines.push(`- ${roleName}：${cleanText}`);
  }
  if (lines.length === 1) return question;
  return `${lines.join('\n')}\n\n访客当前问题：${question}`;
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
    private readonly snapshotRepo?: FsPublicSnapshotRepository | null,
    private readonly dailyBudget?: PrismaIntakeBudgetAdapter | null,
    private readonly openai?: OpenAiDirectRunner | null,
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
    // 0-Token 前置门卫：在消耗全站预算与调用模型前拦截代写代码/注入/做题代理请求
    const guard = evaluateIntakeGuard(body);
    if (!guard.allowed) {
      return {
        nextStep: guard.reply,
        bucketId: 'default',
        aiUsedFlag: false,
        suggestedSlug: null,
        suggestedTitle: null,
        citations: [],
        degradeReason: 'scope-blocked',
        sessionId: options?.sessionId ?? null,
        quickReplies: guard.quickReplies,
        elapsedMs: Date.now() - startedAt,
        firstChunkMs: null,
        model: 'guard',
        tokensIn: 0,
        tokensOut: 0,
      };
    }
    if (this.dailyBudget) {
      const { exceeded } = await this.dailyBudget.consume();
      if (exceeded) {
        return this.fallbackWith(body, options, 'budget-exceeded', startedAt);
      }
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

    try {
      const useGemini = Boolean(this.gemini?.isActive());
      const activeAgent =
        useGemini && typeof this.gemini?.runAgent === 'function'
          ? this.gemini
          : this.openai?.isActive() && typeof this.openai?.runAgent === 'function'
            ? this.openai
            : null;
      if (activeAgent) {
        const targetModel = activeAgent.resolveTarget?.()?.model ?? 'gemini-3.5-flash-lite';
        const compiler = createIntelligentUiStreamCompiler({
          citableTitles: titleBySlug,
          onDelta: onDeltaWithTiming,
          onUiBlock: options?.onUiBlock,
          onUiRetract: options?.onUiRetract,
        });
        const executeTool = createSiteAgentToolExecutor({
          entries,
          citableTitles: titleBySlug,
          snapshotRepo: this.snapshotRepo,
        });
        const run = await activeAgent.runAgent({
          systemInstruction: buildSiteAgentSystemInstruction({
            model: targetModel,
            catalogSummary: buildCatalogSummary(entries),
            currentDate: new Date().toISOString().slice(0, 10),
            profileSummary: buildCompactProfileSummary(),
          }),
          prompt: buildAgentUserPrompt(body, options?.history, options?.sessionId),
          tools: SITE_AGENT_TOOL_DECLARATIONS,
          executeTool,
          citableTitles: titleBySlug,
          maxToolHops: 3,
          maxOutputTokens: 3072,
          timeoutMs: Math.max(this.timeoutMs, 45_000),
          sessionId: options?.sessionId,
          ...(options?.signal ? { signal: options.signal } : {}),
          onText: (chunk) => compiler.push(chunk),
          onStatus: options?.onStatus,
        });
        if (options?.signal?.aborted) {
          throw new Error('runner-aborted');
        }
        const compiled = compiler.finish();
        const plainText = compiled.markdownText.trim();
        const fallbackTitle = compiled.uiBlocks[0]?.title?.trim() || '';
        const nextStep =
          plainText.length >= 2
            ? plainText
            : compiled.uiBlocks.length > 0
              ? fallbackTitle || '已为你生成可交互方案。'
              : '';
        if (!nextStep) return this.fallbackWith(body, options, 'bad-output', startedAt);

        const bucketId =
          compiled.meta.bucketId && VALID_BUCKETS.has(compiled.meta.bucketId)
            ? compiled.meta.bucketId
            : 'default';
        const citations = compiled.citations.slice(0, 3);
        const primary = citations[0] ?? null;
        void this.dailyBudget?.recordTokens(run.usage.inputTokens, run.usage.outputTokens);

        return {
          nextStep,
          bucketId,
          aiUsedFlag: true,
          suggestedSlug: primary?.slug ?? null,
          suggestedTitle: primary?.title ?? null,
          citations,
          degradeReason: null,
          sessionId: run.sessionId ?? options?.sessionId ?? null,
          quickReplies: compiled.meta.quickReplies ?? [],
          segments: compiled.segments,
          toolTrace: run.toolTrace,
          elapsedMs: Date.now() - startedAt,
          firstChunkMs: firstChunkMs ?? run.firstChunkMs ?? null,
          model: run.model,
          tokensIn: run.usage.inputTokens,
          tokensOut: run.usage.outputTokens,
        };
      }

      const onText = onDeltaWithTiming
        ? createIncrementalFieldEmitter(
            (buf) => extractStreamedNextStep(buf) || extractStreamedAnswer(buf),
            onDeltaWithTiming,
          )
        : undefined;
      const prompt = buildSiteToolsPrompt(entries, body, options?.history);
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
