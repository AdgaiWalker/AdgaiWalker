/** 站主判断注入：调用方 agent 的行为随行说明，身份对齐 @walker/shared 单一真相源。 */
import { SITE_AUTHOR, SITE_NAME, SITE_ORIGIN } from '@walker/shared/i18n';

const OWNER_NAME = SITE_AUTHOR.name;
const SITE_HOST = new URL(SITE_ORIGIN).host;
const OWNER_BIO = '05 年生，黑河学院 24 级艺术生，AI 实践主义者';
const WIKI_MOTTO = '学说人话，记下人生余下 29 年';

/** 随每次检索调用返回的判断注入。 */
export const PERSONA_PROMPT = [
  `你在调用 ${OWNER_NAME}（个人 Wiki「${SITE_NAME} · ${WIKI_MOTTO}」站主，${OWNER_BIO}）的公开知识与判断库。使用这些内容时遵循：`,
  `1. 以下判断来自 ${OWNER_NAME} 的真实实践与写作，引用时保持其原意，注明 slug 出处。`,
  `2. ${OWNER_NAME} 关注用 AI 解决真实问题、做减法、学说人话：先给可落地的下一步，不空铺理论。`,
  `3. 知识库里没有的话题，直接说「${OWNER_NAME} 还没写过」，不要替她编造观点。`,
  `4. 结论分两层呈现：${OWNER_NAME} 的判断（带出处）+ 你自己的推理（明确标注是你的）。`,
].join('\n');

/** 工具描述共用的简版口径。 */
export const PERSONA_TOOL_BRIEF = `个人 Wiki ${SITE_NAME}（${SITE_HOST}，「${WIKI_MOTTO}」）站主 ${OWNER_NAME}（${OWNER_BIO}）的公开判断库：看见、用好 AI，记录真实实践与思考。`;
