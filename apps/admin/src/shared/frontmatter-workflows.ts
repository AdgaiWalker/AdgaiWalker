import { isValidContentSlug, normalizeLf, PUBLIC_SUMMARY_PLACEHOLDER } from "@walker/shared/content";
import {
  parseDocFrontmatter,
  quoteFrontmatterText,
  sanitizeInlineText,
  updateDocFrontmatter,
  type FrontmatterPatch,
} from "./frontmatter-core";

const INLINE_TAG_RE = /[ \t，。；、（）()【】]#([\p{L}\p{N}_-]{1,24})(?=$|[\s，。；、！？,.!?:：（）()【】])/gu;
const HEX_TAG_RE = /^[0-9a-fA-F]{3,8}$/;

/** 从 Markdown 正文抽取行内 `#标签`（仅匹配空格或标点后的行内标签，忽略行首 `#标题`、代码块、行内代码、URL 锚点、纯数字与十六进制颜色）。 */
export function extractInlineTags(body: string): string[] {
  const cleaned = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const seen = new Set<string>();
  INLINE_TAG_RE.lastIndex = 0;
  for (let m = INLINE_TAG_RE.exec(cleaned); m; m = INLINE_TAG_RE.exec(cleaned)) {
    const tag = m[1]!;
    if (!HEX_TAG_RE.test(tag) && !/^\d+$/.test(tag)) seen.add(tag);
  }
  return [...seen];
}

/** 从正文首段自动提炼干净摘要（按行剔除标题与续写导语，去除双链括号与 Markdown 标记，≤ 96 字），兜底标题+slug。 */
export function derivePlainSummary(body: string, title: string, slug: string): string {
  const stripped = body.replace(/```[\s\S]*?```/g, "");
  for (const block of stripped.split(/\n\s*\n/)) {
    const line = block
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !/^#/.test(l) && !/^承接自\s+\[\[/.test(l) && !/^!\[/.test(l) && l !== "---")
      .join("\n");
    if (!line) continue;
    const plain = line
      .replace(/\[\[([^\]|\n]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^>\s*/gm, "")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (plain) return plain.length > 96 ? `${plain.slice(0, 95)}…` : plain;
  }
  const cleanTitle = title.trim();
  return cleanTitle ? `${cleanTitle} · ${slug}` : slug;
}

/** 系统自动接管元信息：合入正文 `#标签`，空/占位摘要自动从正文首段提取。 */
export function applySystemMetadata(raw: string, slug: string): string {
  const parsed = parseDocFrontmatter(raw);
  if (!parsed.hasFrontmatter) return raw;
  const patch: FrontmatterPatch = {};
  const inlineTags = extractInlineTags(parsed.body);
  if (inlineTags.length > 0) {
    const merged = [...new Set([...parsed.tags, ...inlineTags])];
    if (merged.length !== parsed.tags.length || merged.some((t, i) => t !== parsed.tags[i])) patch.tags = merged;
  }
  const curSum = parsed.summary.trim();
  const isPlaceholder =
    !curSum ||
    curSum === PUBLIC_SUMMARY_PLACEHOLDER ||
    curSum === slug ||
    curSum === `· ${slug}` ||
    curSum === `${parsed.title.trim() || slug} · ${slug}` ||
    curSum.endsWith(`· ${slug}`) ||
    curSum.startsWith("承接自 ");
  if (isPlaceholder) {
    const derived = derivePlainSummary(parsed.body, parsed.title, slug);
    if (derived && derived !== curSum) patch.summary = derived;
  }
  return Object.keys(patch).length > 0 ? updateDocFrontmatter(raw, patch) : raw;
}

/** 私密与公开草稿单开关联动：私密 ↔ AI-1；公开草稿 ↔ AI-2。 */
export function togglePrivacyMode(raw: string): string {
  const parsed = parseDocFrontmatter(raw);
  return parsed.visibility === "private"
    ? updateDocFrontmatter(raw, { visibility: "draft", aiLevel: "AI-2" })
    : updateDocFrontmatter(raw, { visibility: "private", aiLevel: "AI-1" });
}

/** 一键发布前自动转正：自动同步摘要与 `#标签`，将 draft 升级为 visibility: public 并按需更新 updated。 */
export function promoteDraftForPublish(
  raw: string,
  slug: string,
  today = new Date().toISOString().slice(0, 10),
  existingPublicSummaries?: ReadonlySet<string>,
  options?: { bumpUpdated?: boolean },
): { raw: string; changed: boolean } {
  const preParsed = parseDocFrontmatter(raw);
  if (!preParsed.hasFrontmatter || preParsed.visibility === "private") return { raw, changed: false };
  const withSys = applySystemMetadata(raw, slug);
  const parsed = parseDocFrontmatter(withSys);
  const patch: FrontmatterPatch = {};
  const isPromotingDraft = parsed.visibility === "draft" || parsed.published === false;
  if (isPromotingDraft) patch.visibility = "public";
  if (isPromotingDraft || options?.bumpUpdated === true) patch.updated = today;
  if (parsed.aiLevel === "AI-1") patch.aiLevel = "AI-2";
  if (parsed.title !== parsed.title.trim()) patch.title = parsed.title.trim();
  if (parsed.series !== parsed.series.trim()) patch.series = parsed.series.trim();
  let nextSummary = parsed.summary.trim();
  if (!nextSummary) nextSummary = derivePlainSummary(parsed.body, parsed.title, slug);
  if (existingPublicSummaries?.has(nextSummary)) nextSummary = `${nextSummary}（${parsed.title.trim() || slug}）`;
  if (nextSummary !== parsed.summary) patch.summary = nextSummary;
  const next = Object.keys(patch).length > 0 ? updateDocFrontmatter(withSys, patch) : withSys;
  return { raw: next, changed: next !== normalizeLf(raw) };
}

/** 计算同系列下一篇顺序号（兼容无 seriesOrder 的旧文章，支持为当前篇重设系列时排除自身）。 */
export function computeNextSeriesOrder(
  items: ReadonlyArray<{ slug?: string; series?: string; seriesOrder?: number | null }>,
  seriesName: string,
  current?: { slug?: string; series?: string; seriesOrder?: number | null },
  excludeCurrentSlug = false,
): number {
  const key = seriesName.trim();
  if (!key) return 1;
  let maxOrder = !excludeCurrentSlug && current?.series?.trim() === key && current.seriesOrder != null ? current.seriesOrder : 0;
  for (const entry of items) {
    if (excludeCurrentSlug && current?.slug && entry.slug === current.slug) continue;
    if ((entry.series?.trim() ?? "") === key) maxOrder = Math.max(maxOrder, entry.seriesOrder ?? 1);
  }
  return maxOrder + 1;
}

/** 根据标题生成不与现有文章冲突的 slug（ContentListPage 与续写弹窗共用）。 */
export function autoSlug(text: string, existing?: ReadonlySet<string>): string {
  const dm = text.match(/\b(20\d{2})[-_./]?(\d{1,2})[-_./]?(\d{1,2})\b/);
  const latin = text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").trim().replace(/\s+/g, "-");
  const base = isValidContentSlug(latin) ? latin : dm ? `${dm[1]}-${dm[2].padStart(2, "0")}-${dm[3].padStart(2, "0")}-note` : `post-${new Date().toISOString().slice(0, 10)}`;
  if (!existing?.has(base)) return base;
  let n = 2;
  while (existing.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** 构造新建/续写草稿：新建为空正文，续写自动继承 series/hall/type 并在正文首行预埋 [[sourceSlug]]，不写 related。 */
export function buildContinuationDraft(input: {
  title: string; slug: string; sourceSlug?: string; sourceTitle?: string;
  type?: string; hall?: string; domain?: string; series?: string; seriesOrder?: number | null; today?: string;
}): string {
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const title = sanitizeInlineText(input.title).trim();
  const series = sanitizeInlineText(input.series ?? "").trim();
  const lines = [
    "---", `title: ${quoteFrontmatterText(title)}`, `date: ${today}`, `updated: ${today}`, `type: ${input.type?.trim() || "knowledge"}`,
    "form: note", `domain: ${input.domain?.trim() || "thinking"}`, "intent: clarify", "valueMode: insight",
    ...(input.hall?.trim() ? [`hall: ${input.hall.trim()}`] : []),
    ...(series ? [`series: ${quoteFrontmatterText(series)}`, ...(input.seriesOrder != null && Number.isFinite(input.seriesOrder) ? [`seriesOrder: ${input.seriesOrder}`] : [])] : []),
    `summary: ${quoteFrontmatterText(`${title} · ${input.slug}`)}`, "visibility: draft",
    "aiUsePolicy:", "  level: AI-2", "  readable: true", "  citable: true", "  actionable: false", "---", "",
    ...(input.sourceSlug ? [`承接自 [[${input.sourceSlug}|${sanitizeInlineText(input.sourceTitle ?? "").trim() || input.sourceSlug}]]。`, ""] : []),
    "",
  ];
  return lines.join("\n");
}
