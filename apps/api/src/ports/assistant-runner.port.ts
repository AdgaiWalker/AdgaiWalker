/**
 * 助手运行器端口：网关只依赖本接口，实现可换（规则兜底 / harness AI）。
 * 会话由首次 ask 自然产生，返回的 sessionId 供后续多轮复用；
 * 实现方自行持有会话真相（harness 侧 / 规则侧无状态）。
 */
import type { AssistantRunResult } from '@walker/shared/assistant';

export interface AssistantCitableEntry {
  slug: string;
  title: string;
  summary: string;
  tags: string[];
  actionable: boolean;
  body: string;
}

export interface AssistantAskInput {
  /** null 表示新会话；非空为上一轮返回的会话标识（网关已校验归属） */
  sessionId: string | null;
  text: string;
  /** 访客标识（anon-id），供实现方做会话命名与审计 */
  visitorKey: string;
  /** 上层已读取的可引用快照条目；提供时适配器可直接复用，避免重复读盘 */
  citableEntries?: readonly AssistantCitableEntry[];
  /** 当前聚焦的文章 slug：若存在且在可引用条目内，优先附带该篇正文 */
  focusSlug?: string | null;
  /** 端到端取消：浏览器断流时网关置 abort，实现方应停止等待并走规则兜底 */
  signal?: AbortSignal;
}

export interface AssistantRunnerPort {
  ask(input: AssistantAskInput): Promise<AssistantRunResult>;
  /** 可选流式实现：增量回调 onText，终值仍走 Run 合同；未实现时调用方回落 ask */
  askStream?(
    input: AssistantAskInput,
    onText: (delta: string) => void,
  ): Promise<AssistantRunResult>;
}

export const ASSISTANT_RUNNER = Symbol('ASSISTANT_RUNNER');
export const RULE_ASSISTANT = Symbol('RULE_ASSISTANT');
