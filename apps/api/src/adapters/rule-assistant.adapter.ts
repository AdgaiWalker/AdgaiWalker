/**
 * 规则兜底适配器 — AI 关闭 / 降级时的诚实非空回答（PRD 非协商第 1 条）。
 * 无状态：优先按问题与 focusSlug 匹配公开快照相关笔记，匹配不到回退最新三条，并诚实告知 AI 未启用。
 */
import { Inject, Injectable } from '@nestjs/common';
import { packFirstTurnContext, type AssistantRunResult } from '@walker/shared/assistant';
import type {
  AssistantAskInput,
  AssistantRunnerPort,
} from '../ports/assistant-runner.port';
import { FsSiteContentIndex, type SiteContentFullEntry } from './fs-site-content-index';

@Injectable()
export class RuleAssistantAdapter implements AssistantRunnerPort {
  constructor(
    @Inject(FsSiteContentIndex) private readonly index: FsSiteContentIndex,
  ) {}

  async ask(input: AssistantAskInput): Promise<AssistantRunResult> {
    let entries: SiteContentFullEntry[] = [];
    try {
      entries = await this.index.loadCitableFull();
    } catch {
      entries = [];
    }
    const packed = packFirstTurnContext(entries, input.text, {
      focusSlug: input.focusSlug,
      maxBodies: 3,
    });
    const matched = packed.includedSlugs
      .map((slug) => entries.find((e) => e.slug === slug))
      .filter((e): e is SiteContentFullEntry => Boolean(e));
    const top = matched.length > 0 ? matched : entries.slice(0, 3);
    const lines = ['当前站内 AI 助手未启用或暂时离线，先根据你的问题匹配了站内相关笔记：'];
    if (top.length) {
      lines.push(
        ...top.map((e) => `- 《${e.title}》（/posts/${e.slug}）`),
      );
    } else {
      lines.push('暂时没有读取到可引用的公开笔记。');
    }
    lines.push('你也可以前往 /tools 描述具体卡点，或邮件联系 Dora：praxiswalker@outlook.com');
    return {
      answer: lines.join('\n'),
      citations: top.map((e) => ({ slug: e.slug })),
      sessionId:
        input.sessionId ?? `rule-${input.visitorKey}-${Date.now().toString(36)}`,
      aiUsedFlag: false,
      elapsedMs: 0,
    };
  }
}
