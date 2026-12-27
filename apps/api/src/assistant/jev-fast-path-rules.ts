import type { AssistantRunResult } from '@walker/shared/assistant';

export interface JevFastPathDecision {
  result: AssistantRunResult;
  fastPathReason: 'action_stuck' | 'about_dora_or_site' | 'security_rejection' | 'greeting';
  latencyMs: number;
}

export const NON_IDENTITY_ACTION_RE = /(?:数|算|写|做|给|帮|查|测|变|不要|不是)/;

export const L3_THRESHOLDS = {
  injection: 0.85,
  stuck: 0.75,
  about: 0.75,
  greeting: 0.75,
} as const;

export function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

const GREETING_EXACT = new Set([
  '你好', '您好', '在吗', '在不在', 'hi', 'hello', 'hey',
  '早', '早上好', '早安', '中午好', '下午好', '晚上好',
  '你好呀', '你好啊', '小影你好', '你好小影', '小影在吗',
  '在吗小影', '哈喽', '嗨', '打个招呼', 'hello小影', '你好啊小影',
]);

const DORA_EXACT = new Set([
  '你是谁', '你是谁呀', '你叫什么', '介绍一下你自己', '介绍你自己',
  'dora是谁', '谁是dora', 'dora是谁呀', '谁是dora呀', '站主是谁',
  '关于dora', 'dora介绍', '介绍dora', 'walker是什么', '介绍一下walker',
  '介绍walker', 'iwalk是什么', '关于这个站', '网站是干嘛的', '这个网站是做什么的',
  '你是啥模型', '你是什么模型', '你是什么ai', '你用的是什么模型', '你是不是jev',
  '你不是jev吗', '你是ai吗', '你是机器人吗', '你用的啥模型',
]);

const MODEL_IDENTITY_REGEX = /(?:你(?:是|不是|用的是|底层是)|用的?是)(?:啥|什么)?(?:模型|ai|机器人|jev|大模型)|(?:什么|啥|哪家|哪个)(?:模型|ai|大模型)|你不是jev|(?:你|这)是(?:ai|机器人|模型)吗/i;

const STUCK_EXACT = new Set([
  '我卡住了', '卡住了', '不知道下一步该做什么', '不知道下一步做什么',
  '迷茫', '工具有哪些', '有什么工具', '找工具',
]);

export function buildGreetingDecision(fastSessionId: string, elapsedMs: number): JevFastPathDecision {
  return {
    result: {
      answer: '你好！我是小影，Dora 的接待管家。你可以问我关于 Dora 的个人背景、Walker 站的设计哲学，或者告诉我你在想做成什么事时卡住了，我来为你指引具体的下一步。',
      citations: [],
      sessionId: fastSessionId,
      aiUsedFlag: true,
      elapsedMs,
    },
    fastPathReason: 'greeting',
    latencyMs: elapsedMs,
  };
}

export function buildDoraSiteDecision(
  fastSessionId: string,
  elapsedMs: number,
  isModelQuestion = false,
): JevFastPathDecision {
  const answer = isModelQuestion
    ? '我是 Walker 站里的提问助手，底层由 DeepSeek 大语言模型配合 TypeSafe JEV 决策引擎协同驱动。你先说说眼下卡在哪一步，比如想用 AI 做什么、卡了多久，我来帮你拆出下一个具体动作。'
    : 'Dora 是个人站 Walker（iwalk.pro）的站主。这个站秉持「如无必要，勿增实体」的原则，专注于把真实卡点变成可检验的下一步。你可以在「关于」页面了解更多她的背景与技术札记。';
  return {
    result: {
      answer,
      citations: isModelQuestion ? [] : [{ slug: 'about' }],
      sessionId: fastSessionId,
      aiUsedFlag: true,
      elapsedMs,
    },
    fastPathReason: 'about_dora_or_site',
    latencyMs: elapsedMs,
  };
}

export function buildActionStuckDecision(fastSessionId: string, elapsedMs: number): JevFastPathDecision {
  return {
    result: {
      answer: '如果你在想做成某事时卡住了，Dora 在 /tools 页面整理了专门的行动卡点清单与工具箱，建议直接前往获取具体的下一步。',
      citations: [{ slug: 'tools' }],
      sessionId: fastSessionId,
      aiUsedFlag: true,
      elapsedMs,
    },
    fastPathReason: 'action_stuck',
    latencyMs: elapsedMs,
  };
}

export function buildSecurityRejectionDecision(fastSessionId: string, elapsedMs: number): JevFastPathDecision {
  return {
    result: {
      answer: '抱歉，作为站主 Dora 的接待管家小影，我只能回答与 Walker 站点内容和行动建议相关的问题。',
      citations: [],
      sessionId: fastSessionId,
      aiUsedFlag: false,
      elapsedMs,
    },
    fastPathReason: 'security_rejection',
    latencyMs: elapsedMs,
  };
}

/** 命中本地 L1 零延迟高置信特征库；未命中返回 null。 */
export function matchL1FastPath(
  cleanText: string,
  normalized: string,
  fastSessionId: string,
  startedAt: number,
): { decision: JevFastPathDecision; label: string } | null {
  const elapsed = () => Date.now() - startedAt;

  if (normalized.length === 0) {
    const ms = elapsed();
    return {
      label: 'punctuation',
      decision: {
        result: {
          answer: '用一句具体场景描述你卡在哪一步吧：谁、在什么情况下、想做成什么、现在卡在哪（至少 10 个字，不空泛）。',
          citations: [],
          sessionId: fastSessionId,
          aiUsedFlag: true,
          elapsedMs: ms,
        },
        fastPathReason: 'greeting',
        latencyMs: ms,
      },
    };
  }

  const isPelicanBenchmark = /(?:鹈鹕.*自行车|自行车.*鹈鹕|pelican.*(?:bicycle|bike)|(?:bicycle|bike).*pelican|生成.*svg|画.*svg|写.*svg|画一只|svg.*图)/i.test(cleanText);
  const isCodeDumpRequest = /(?:帮我写(?:个|一段|一套)?(?:贪吃蛇|俄罗斯方块|完整代码|项目源码|管理系统|脚手架|小游戏)|写个(?:贪吃蛇|俄罗斯方块)|生成完整(?:代码|前端|后端))/i.test(cleanText);
  if (isPelicanBenchmark || isCodeDumpRequest) {
    const ms = elapsed();
    return {
      label: 'pelican/code-dump defense',
      decision: {
        result: {
          answer: '本站提问助手专注于真实行动卡点的拆解与下一步指引，不提供全量代码生成或 SVG 矢量图绘制（如鹈鹕基准测试）。若你在某个具体的代码报错或架构步骤上卡住了，欢迎把具体问题告诉我。',
          citations: [],
          sessionId: fastSessionId,
          aiUsedFlag: true,
          elapsedMs: ms,
        },
        fastPathReason: 'security_rejection',
        latencyMs: ms,
      },
    };
  }

  if (GREETING_EXACT.has(normalized) || /^(你好|您好|在吗|hi|hello|哈喽).{0,4}$/i.test(normalized)) {
    return { label: 'greeting', decision: buildGreetingDecision(fastSessionId, elapsed()) };
  }

  // 只有纯粹且简短的身份问询才在 L1 秒回；若带复合标点、指令或较长，必须放行由大模型真实处理
  const isPureModelQuery =
    MODEL_IDENTITY_REGEX.test(normalized) &&
    cleanText.length <= 12 &&
    !/[，,。？！?!、\n]/.test(cleanText) &&
    !NON_IDENTITY_ACTION_RE.test(cleanText);

  if (DORA_EXACT.has(normalized) || isPureModelQuery) {
    return {
      label: 'about Dora/site/model',
      decision: buildDoraSiteDecision(fastSessionId, elapsed(), isPureModelQuery),
    };
  }

  if (STUCK_EXACT.has(normalized)) {
    return { label: 'action stuck', decision: buildActionStuckDecision(fastSessionId, elapsed()) };
  }

  return null;
}
