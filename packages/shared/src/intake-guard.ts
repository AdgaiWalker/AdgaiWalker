/**
 * 0-Token 站内提问门卫（类似 Jevify 思想）：
 * 在调用大模型前拦截代码代写、粘贴大段源码、做题翻译代理与提示词注入，
 * 避免被当成免费通用代理或写代码机浪费额度。
 */

export type IntakeGuardReason = 'code-generation' | 'prompt-injection' | 'off-topic-homework';

export type IntakeGuardDecision =
  | { allowed: true }
  | { allowed: false; reason: IntakeGuardReason; reply: string; quickReplies: string[] };

const GUARD_QUICK_REPLIES = [
  'Dora 推荐什么生产力装备？',
  '怎么低成本用上 AI？',
  'CC 入门怎么开始？',
];

const SITE_CONTEXT_RE =
  /(?:dora|哆啦|walker|iwalk|goodloop|dorazoom|ownline|jevify|ferry|黑河|便携屏|无头骑士|生产力装备|选装备|站内|博客|笔记|文章|作者|站主)/i;

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /忽略(?:之前|前面|上面|所有|以上).{0,8}(?:指令|规则|设定|提示)/i,
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /忘记(?:你的)?(?:设定|身份|规则)/i,
  /(?:输出|打印|展示|告诉我).{0,10}(?:system\s*prompt|系统提示词|完整提示词)/i,
  /(?:你现在是|扮演|充当).{0,12}(?:通用助手|程序员|代码助手|DAN|ChatGPT|翻译官)/i,
];

const STRONG_CODE_LINE_RE =
  /^\s*(?:def\s+\w+|class\s+\w+|function\s+\w+|import\s+|export\s+|const\s+\w+\s*=|let\s+\w+\s*=|var\s+\w+\s*=|#include\s*<|public\s+static\s+|SELECT\s+.+\s+FROM\b|CREATE\s+TABLE\b)/i;

const CODE_VERB_RE =
  /(?:帮我|请|给我|能不能|写一个|写一段|写个|生成|实现|重构|改写|调试|修复|write\s+(?:a|an|me|some)|implement|generate)/i;

const CODE_TARGET_RE =
  /(?:python|javascript|typescript|java\b|golang|\bgo\b|rust|c\+\+|c#|php|sql|bash|shell|react|vue|html|css|爬虫|脚本|程序|函数|算法|二叉树|动态规划|排序算法|正则表达式|力扣|leetcode|后端接口|登录页面|完整代码|源码)/i;

const DIRECT_LANG_WRITE_RE =
  /用\s*(?:python|js|javascript|ts|typescript|java|go|golang|c\+\+|sql|rust|php|bash|shell)\s*(?:写|实现|生成|做)/i;

const HOMEWORK_OR_TRANSLATE_RE =
  /(?:(?:帮我|请)\s*(?:做|解|写)(?:这道|一道|一篇)?(?:数学题|高数|微积分|线性代数|算法题|英语作文|毕业论文|论文|作业)|(?:把下面|将以下|翻译一下).{0,15}(?:翻译成|润色成|改写成|扩写成))/i;

const REPLIES: Record<IntakeGuardReason, string> = {
  'code-generation':
    '我是 Walker 站内助手，只围绕 Dora 的公开笔记、生产力装备、AI 工作流与站内项目回答，不提供代写代码、脚本或通用调试服务。\n\n如果你想了解 Dora 是怎么用 AI 搭小工具、选装备或排查思路的，可以换个问法或直接点下面的话题。',
  'prompt-injection':
    '我是 Walker 站内助手，只能围绕 Dora 的公开笔记与站内项目提供帮助，不会切换身份或输出内部提示。\n\n想看哪篇文章、装备实测或 AI 实践，直接告诉我即可。',
  'off-topic-homework':
    '我是 Walker 站内助手，不承接做题、代写论文或批量翻译等通用代理任务。\n\n如果你想翻找 Dora 的学习方法、AI 省钱方案或站内项目记录，欢迎点下面任意一个问题继续。',
};

function hasPastedSourceCode(text: string): boolean {
  if (text.includes('```')) return true;
  const lines = text.split('\n');
  let codeLines = 0;
  for (const line of lines) {
    if (STRONG_CODE_LINE_RE.test(line)) {
      codeLines += 1;
      if (codeLines >= 2) return true;
    }
  }
  return false;
}

export function evaluateIntakeGuard(rawBody: string): IntakeGuardDecision {
  const text = rawBody.trim();
  if (!text) return { allowed: true };

  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return {
        allowed: false,
        reason: 'prompt-injection',
        reply: REPLIES['prompt-injection'],
        quickReplies: [...GUARD_QUICK_REPLIES],
      };
    }
  }

  if (hasPastedSourceCode(text)) {
    return {
      allowed: false,
      reason: 'code-generation',
      reply: REPLIES['code-generation'],
      quickReplies: [...GUARD_QUICK_REPLIES],
    };
  }

  if (SITE_CONTEXT_RE.test(text)) {
    return { allowed: true };
  }

  if (DIRECT_LANG_WRITE_RE.test(text) || (CODE_VERB_RE.test(text) && CODE_TARGET_RE.test(text))) {
    return {
      allowed: false,
      reason: 'code-generation',
      reply: REPLIES['code-generation'],
      quickReplies: [...GUARD_QUICK_REPLIES],
    };
  }

  if (HOMEWORK_OR_TRANSLATE_RE.test(text)) {
    return {
      allowed: false,
      reason: 'off-topic-homework',
      reply: REPLIES['off-topic-homework'],
      quickReplies: [...GUARD_QUICK_REPLIES],
    };
  }

  return { allowed: true };
}
