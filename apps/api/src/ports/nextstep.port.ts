import type {
  DegradeReason,
  IntelligentUiBlock,
  IntakeReplySegment,
  IntakeToolTraceItem,
} from '@walker/shared/assistant';

export interface NextStepHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface NextStepCitation {
  slug: string;
  title: string;
}

export interface NextStepOptions {
  history?: NextStepHistoryItem[];
  sessionId?: string;
  signal?: AbortSignal;
  onNextStepDelta?: (delta: string) => void;
  onStatus?: (text: string) => void;
  onUiBlock?: (block: IntelligentUiBlock) => void;
  onUiRetract?: (id: string) => void;
}

export interface NextStepResult {
  nextStep: string;
  bucketId: string;
  aiUsedFlag: boolean;
  /** AI 策略可带至多一篇主推可引用文章；规则版恒为 null */
  suggestedSlug?: string | null;
  /** 与 suggestedSlug 配套的站内标题（取自内容索引，不信任模型原文） */
  suggestedTitle?: string | null;
  /** 多篇已核验站内引用（最多 3 篇，全部来自可引用公开快照） */
  citations?: NextStepCitation[];
  /** 降级原因（ai-disabled / timeout / bad-output / runtime-error 等）；正常 AI 为 null */
  degradeReason?: DegradeReason | null;
  sessionId?: string | null;
  /** 启发式延伸/追问选项 */
  quickReplies?: string[];
  /** 生成式 UI 交错段落（Markdown 与声明式组件块） */
  segments?: IntakeReplySegment[];
  /** 本轮 Agent 调用站内工具的轨迹 */
  toolTrace?: IntakeToolTraceItem[];
  elapsedMs?: number;
  firstChunkMs?: number | null;
  model?: string | null;
  tokensIn?: number;
  tokensOut?: number;
}

export interface NextStepStrategyPort {
  generate(body: string, options?: NextStepOptions): Promise<NextStepResult>;
}

export const NEXT_STEP_STRATEGY = Symbol('NEXT_STEP_STRATEGY');
