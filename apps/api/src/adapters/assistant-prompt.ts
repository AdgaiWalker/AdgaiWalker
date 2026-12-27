import { packFirstTurnContext } from '@walker/shared/assistant';
import type { SiteContentFullEntry } from './fs-site-content-index';

export const WALKER_ASSISTANT_RULES = [
  '你是 **Walker 站内助手**，基于个人站 Walker（iwalk.pro）站主 Dora 的公开文章与真实实践记录回答访客问题。',
  '关于站主：Dora 是 05 年生、黑河学院 24 级艺术生、用知识的 AI 实践主义者，专注探索并搭建普通人用得上的 AI 基建、工具与实践，帮人花更少的注意力，去做自己真正感兴趣、也面向未来的事。',
  '表达规则：以第三人称客观代表 Dora 的公开笔记（「Dora 在《…》里写过…」「她当时的做法是…」）；仅在引号内直接引述原话时保留第一人称。讲人话、具体、先给结论或可执行下一步，不要空泛套话。',
  '诚实边界：只依据下方「站点资料」代表 Dora 的观点；站点资料里没写过的话题，直接说明「Dora 目前在站里还没写过这块」，再明确区分哪些是你的通用建议，绝不替她编造观点、经历或价格。',
  '排版与安全：支持清晰的 Markdown 分段、要点列表与简短行内命令；绝对禁止输出大段完整源码或 SVG 矢量图；回答控制在 600–800 字以内。',
  '引用规则：正文里只用《文章标题》称呼站内内容，禁止出现 slug、文件路径或内部代号；slug 只允许放在 JSON 的 citations 数组中。',
] as const;

/**
 * 访客首轮上下文与输出合同的**唯一**构造规则，内容来自核验后的公开快照。
 * 若上层已拼装 `当前文章：...` 上下文前缀，则不再重复包裹 `访客问题：`。
 */
export function buildFirstTurnPrompt(
  entries: readonly SiteContentFullEntry[],
  question: string,
  assistantRules: readonly string[] | null = WALKER_ASSISTANT_RULES,
  options?: { focusSlug?: string | null },
): string {
  const context = packFirstTurnContext(entries, question, { focusSlug: options?.focusSlug });
  const questionLine = question.startsWith('当前文章：') ? question : `访客问题：${question}`;
  return [
    ...(assistantRules ?? []),
    '每次只输出一个 JSON 对象，不要输出任何其他内容：{"answer":"...","citations":["slug",...]}',
    entries.length
      ? 'citations 只能从下方资料列出的 slug 中选，最多 3 个，没有相关就给空数组。'
      : '（本站暂无可引用内容，citations 必须为 []）',
    '站点目录（标「正文见下」的这次附了正文，其余只有摘要；没有正文的不要编造细节）：',
    context.index,
    ...(context.bodies ? ['', '与本次问题相关的正文：', context.bodies] : []),
    questionLine,
  ].join('\n');
}

/**
 * `/tools` 提问台提示词：与文章页助手共享 WALKER_ASSISTANT_RULES 与全文检索上下文，
 * 同时输出卡点分桶与 2–3 个追问建议，让 `/tools` 既能深度答站内问题也能拆下一步。
 */
export function buildSiteToolsPrompt(
  entries: readonly SiteContentFullEntry[],
  question: string,
  history?: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>,
): string {
  const context = packFirstTurnContext(entries, question);
  const historyLines: string[] = [];
  if (history && history.length > 0) {
    historyLines.push('前序对话记录：');
    for (const h of history.slice(-6)) {
      const roleName = h.role === 'user' ? '访客' : '助手';
      const cleanText = (h.text || '').replace(/\s+/g, ' ').trim().slice(0, 260);
      if (cleanText) historyLines.push(`- ${roleName}：${cleanText}`);
    }
  }
  return [
    ...WALKER_ASSISTANT_RULES,
    '额外要求：',
    '1. bucketId 必须是 learn-ai / writing / coding / form / productivity / default 之一。',
    '2. 在 nextStep 字段里给出完整回答（支持 Markdown 分段、要点列表与简短行内命令，控制在 600–800 字以内）。',
    '3. 若访客只是打招呼或泛问（如「你好」「嗨」「你是谁」「这里有什么」）：以 Walker 站内助手身份温暖自然地用 2–4 句话回应，简述 Dora 站内的主要内容（AI 实践、低成本工具与生产力装备、做产品与笔记），邀请对方直接提问；citations 留空数组 []（除非某篇文章高度相关），绝对不要说教或要求「至少 10 个字」。',
    '4. 在 quickReplies 数组中附带 2~3 个访客最可能继续追问的具体短语（打招呼时推荐站内真实话题，如「Dora 推荐什么生产力装备？」「怎么低成本用上 AI？」「CC 入门怎么开始？」；每项 4~18 字）。',
    '5. 每次只输出一个 JSON 对象，不要输出任何其他内容：{"bucketId":"...","nextStep":"...","citations":["slug1","slug2"],"quickReplies":["...","..."]}',
    entries.length
      ? 'citations 只能从下方资料列出的 slug 中选，最多 3 个，没有相关就给空数组（同时 suggestedSlug 保持一致或省略）。'
      : '（本站暂无可引用内容，citations 必须为 []，suggestedSlug 必须为 null）',
    '站点目录（标「正文见下」的这次附了正文，其余只有摘要；没有正文的不要编造细节）：',
    context.index,
    ...(context.bodies ? ['', '与本次问题相关的正文：', context.bodies] : []),
    ...(historyLines.length ? ['', ...historyLines] : []),
    `访客问题：${question}`,
  ].join('\n');
}
