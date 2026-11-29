/**
 * AI nextStep 策略 — 访客卡点 → AgentRunner 产出结构化建议。
 * 红线执行：
 * - AI_ENABLED≠true 直接走规则版（AI 可关，关 AI 时 nextStep 仍非空）
 * - runner 超时/异常/输出不合契约 → 规则兜底，aiUsedFlag=false
 * - 推荐文章只来自内容索引（readable+citable），AI 原文里的 slug 不在集合内即丢弃
 */
import { Injectable } from '@nestjs/common';
import { extractStreamedNextStep, parseAiNextStepOutput } from '@walker/shared';
import type { AppConfigPort } from '../config/config.port';
import {
  AGENT_RUNNER,
  type AgentRunnerPort,
} from '../ports/agent-runner.port';
import {
  type NextStepOptions,
  type NextStepResult,
  type NextStepStrategyPort,
} from '../ports/nextstep.port';
import {
  SITE_CONTENT_INDEX,
  type SiteContentIndexEntry,
  type SiteContentIndexPort,
} from '../ports/site-content-index.port';
import { RuleNextStepAdapter } from './rule-nextstep.adapter';

/** 访客同步等待，AI 链路必须在这个预算内出结果，超时降级规则 */
export const AI_NEXT_STEP_TIMEOUT_MS = 15_000;

export function buildAiNextStepPrompt(
  body: string,
  entries: readonly SiteContentIndexEntry[],
  history?: Array<{ role: 'user' | 'assistant'; text: string }>,
): string {
  const lines = entries.map(
    (e) =>
      `- ${e.slug}｜${e.title}${e.actionable ? '｜可整理为行动步骤' : ''}${e.summary ? `｜${e.summary}` : ''}${e.tags.length ? `｜#${e.tags.join(' #')}` : ''}`,
  );
  const historyLines: string[] = [];
  if (history && history.length > 0) {
    historyLines.push('前序对话记录：');
    for (const h of history.slice(-6)) {
      const roleName = h.role === 'user' ? '访客' : '助手';
      const cleanText = (h.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (cleanText) {
        historyLines.push(`- ${roleName}：${cleanText}`);
      }
    }
  }

  return [
    '你是个人站 Walker 的提问助手。访客描述了自己的卡点，你要给出一个最小、可执行的下一步。',
    '规则：',
    '1. nextStep 是一句口语化的具体行动指令，不超过 120 字，不空泛、不列清单。',
    '2. 只有当某篇「可引用内容」确实对准卡点时，才把它的 slug 填进 suggestedSlug；至多一篇；没有就填 null，不要硬推。',
    '3. bucketId 必须是 learn-ai / writing / coding / form / productivity / default 之一。',
    '4. 若访客在询问前序对话、刚才说了什么、上下文测试、闲聊，或者发出了明确指令（如数数、计算、写诗、确认模型），结合前序对话记录如实回应或执行指令，再自然引导其告知实际卡点。',
    '5. 防范无边界代码生成与鹈鹕测试：绝对禁止输出大段程序代码或 SVG 矢量图代码（如鹈鹕骑自行车测试或类似 SVG 请求）。若访客要求编写全量程序、生成 SVG 或进行整活测试，一律礼貌拒绝，在 nextStep 中用不超过 120 字说明本站定位仅限卡点拆解，不生成大段代码或 SVG，并引导其告知具体开发卡点。',
    '6. 附带生成 2~3 个最可能卡住的具体延伸动作或追问短语，放在 quickReplies 数组中（每项 4~14 字），方便访客单键点击继续。',
    '7. 只输出一个 JSON 对象，不要输出其它内容：{"bucketId":"...","nextStep":"...","suggestedSlug":null,"quickReplies":["...","..."]}',
    lines.length ? '可引用内容（仅限以下条目可推荐）：' : '（本站暂无可引用内容，suggestedSlug 必须为 null）',
    ...lines,
    ...(historyLines.length ? ['', ...historyLines] : []),
    `当前访客卡点：${body}`,
  ].join('\n');
}

@Injectable()
export class AiNextStepAdapter implements NextStepStrategyPort {
  constructor(
    private readonly config: AppConfigPort,
    private readonly runner: AgentRunnerPort,
    private readonly index: SiteContentIndexPort,
    private readonly fallback: NextStepStrategyPort = new RuleNextStepAdapter(),
    private readonly timeoutMs: number = AI_NEXT_STEP_TIMEOUT_MS,
  ) {}

  async generate(body: string, options?: NextStepOptions): Promise<NextStepResult> {
    if (!this.config.isAiEnabled()) {
      return this.fallback.generate(body, options);
    }
    // 索引不可用时带空包继续：通用建议仍可用，slug 推荐自动失效
    let entries: SiteContentIndexEntry[] = [];
    try {
      entries = await this.index.loadCitable();
    } catch {
      entries = [];
    }
    const citableSlugs = new Set(entries.map((e) => e.slug));
    let streamedBuffer = '';
    let visibleLength = 0;
    const onText = options?.onNextStepDelta
      ? (rawDelta: string) => {
          streamedBuffer += rawDelta;
          const visible = extractStreamedNextStep(streamedBuffer);
          if (visible.length > visibleLength) {
            options.onNextStepDelta!(visible.slice(visibleLength));
            visibleLength = visible.length;
          }
        }
      : undefined;
    try {
      const run = await this.runner.run({
        prompt: buildAiNextStepPrompt(body, entries, options?.history),
        cwd: process.cwd(),
        timeoutMs: this.timeoutMs,
        sessionId: options?.sessionId,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(onText ? { onText } : {}),
      });
      const parsed = parseAiNextStepOutput(run.output, citableSlugs);
      if (!parsed) return this.fallback.generate(body, options);
      const suggested = entries.find((e) => e.slug === parsed.suggestedSlug);
      return {
        nextStep: parsed.nextStep,
        bucketId: parsed.bucketId,
        aiUsedFlag: true,
        suggestedSlug: parsed.suggestedSlug,
        suggestedTitle: suggested?.title ?? null,
        sessionId: run.sessionId ?? options?.sessionId ?? null,
        quickReplies: parsed.quickReplies ?? [],
      };
    } catch (error) {
      // 降级原因落日志（AI 可用率排查；失败如实，不假装 AI）
      console.error('[nextstep] AI 降级：', error instanceof Error ? error.message : error);
      return this.fallback.generate(body, options);
    }
  }
}
