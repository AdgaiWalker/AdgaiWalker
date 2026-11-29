export interface NextStepHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface NextStepOptions {
  history?: NextStepHistoryItem[];
  sessionId?: string;
  signal?: AbortSignal;
  onNextStepDelta?: (delta: string) => void;
}

export interface NextStepResult {
  nextStep: string;
  bucketId: string;
  aiUsedFlag: boolean;
  /** AI 策略可带至多一篇可引用文章推荐；规则版恒为 null */
  suggestedSlug?: string | null;
  /** 与 suggestedSlug 配套的站内标题（取自内容索引，不信任模型原文） */
  suggestedTitle?: string | null;
  sessionId?: string | null;
  /** 启发式延伸/追问选项 */
  quickReplies?: string[];
}

export interface NextStepStrategyPort {
  generate(body: string, options?: NextStepOptions): Promise<NextStepResult>;
}

export const NEXT_STEP_STRATEGY = Symbol('NEXT_STEP_STRATEGY');
