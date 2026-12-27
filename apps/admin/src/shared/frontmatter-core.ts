import { normalizeLf, resolveVisibility, type ContentVisibility } from "@walker/shared/content";

export type AiUseLevel = "AI-1" | "AI-2" | "AI-3" | "AI-4";

export interface ParsedDocFrontmatter {
  hasFrontmatter: boolean;
  yaml: string | null;
  body: string;
  title: string;
  summary: string;
  type: string;
  tags: string[];
  visibility: ContentVisibility;
  published: boolean | undefined;
  aiLevel: AiUseLevel;
  series: string;
  seriesOrder: number | null;
  hall: string;
  domain: string;
}

export interface FrontmatterPatch {
  title?: string;
  summary?: string;
  type?: string;
  hall?: string;
  visibility?: ContentVisibility;
  aiLevel?: AiUseLevel;
  tags?: string[];
  updated?: string;
  series?: string;
  seriesOrder?: number | null;
  body?: string;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?([\s\S]*)$/;
const BLOCK_SCALAR_RE = /^([>|])([+-])?\d*$/;

function unquote(v: string): string {
  const s = v.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try { return JSON.parse(s) as string; } catch {
      return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

export function sanitizeInlineText(v: string): string {
  return v.replace(/[\r\n\u2028\u2029]+/g, " ");
}

export function sanitizeMarkdownBody(v: string): string {
  return normalizeLf(v).replace(/[\u2028\u2029]/g, "\n");
}

// 严禁在输入期 .trim()：受控标题/摘要/系列输入框必须完整保留尾随空格，避免输入法或英文单词敲空格被吞
export const quoteFrontmatterText = (v: string) => JSON.stringify(sanitizeInlineText(v));

/** 定位顶层 key 及其全部缩进续行范围 [start, end)（单点范围查找，杜绝改写多行块标量时残留孤立缩进行）。 */
function findKeyRange(lines: string[], key: string): { start: number; end: number; header: string } | null {
  const re = new RegExp(`^${key}:[ \\t]*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const header = m[1].trim();
    let end = i + 1;
    while (end < lines.length && (/^[ \t]+/.test(lines[end]) || lines[end].trim() === "")) {
      end++;
    }
    while (end > i + 1 && lines[end - 1].trim() === "") end--;
    return { start: i, end, header };
  }
  return null;
}

function readBlockScalar(bodyLines: string[], folded: boolean): string {
  const indents = bodyLines.filter((l) => l.trim().length > 0).map((l) => l.match(/^[ \t]*/)?.[0].length ?? 0);
  const minIndent = indents.length ? Math.min(...indents) : 0;
  const stripped = bodyLines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l.trim()));
  if (!folded) return stripped.join("\n").trim();
  const out: string[] = [];
  let para: string[] = [];
  for (const line of stripped) {
    if (line.trim() === "") {
      if (para.length) { out.push(para.join(" ")); para = []; }
    } else {
      para.push(line.trim());
    }
  }
  if (para.length) out.push(para.join(" "));
  return out.join("\n").trim();
}

function readScalar(yaml: string, key: string): string | undefined {
  const lines = yaml.split("\n");
  const range = findKeyRange(lines, key);
  if (!range) return undefined;
  const blockMatch = range.header.match(BLOCK_SCALAR_RE);
  if (blockMatch) return readBlockScalar(lines.slice(range.start + 1, range.end), blockMatch[1] === ">");
  if (!range.header && range.end > range.start + 1) {
    return readBlockScalar(lines.slice(range.start + 1, range.end), true);
  }
  return unquote(range.header);
}

function replaceKeyLines(yaml: string, key: string, replacement: string[] | null): string {
  const lines = yaml.split("\n");
  const range = findKeyRange(lines, key);
  if (range) {
    lines.splice(range.start, range.end - range.start, ...(replacement ?? []));
    return lines.join("\n");
  }
  if (!replacement) return yaml;
  return [...lines, ...replacement].join("\n");
}

function readTags(yaml: string): string[] {
  const lines = yaml.split("\n");
  const range = findKeyRange(lines, "tags");
  if (!range) return [];
  const inline = range.header.match(/^\[(.*)\]$/);
  if (inline) return inline[1].split(",").map(unquote).filter(Boolean);
  return lines
    .slice(range.start + 1, range.end)
    .map((l) => l.match(/^[ \t]+-[ \t]+(.+)$/)?.[1] ?? "")
    .map(unquote)
    .filter(Boolean);
}

const AI_LEVELS: ReadonlySet<string> = new Set(["AI-1", "AI-2", "AI-3", "AI-4"]);

function readAiPolicy(yaml: string): { level: AiUseLevel; reasonLine?: string } {
  const lines = yaml.split("\n");
  const range = findKeyRange(lines, "aiUsePolicy");
  if (!range) return { level: "AI-2" };
  const sub = lines.slice(range.start + 1, range.end);
  const rawLevel = unquote(sub.find((l) => /^[ \t]+level:/.test(l))?.replace(/^[ \t]+level:[ \t]*/, "") ?? "");
  const level = (AI_LEVELS.has(rawLevel) ? rawLevel : "AI-2") as AiUseLevel;
  const reasonLine = sub.find((l) => /^[ \t]+reason:/.test(l));
  return { level, reasonLine };
}

export function parseDocFrontmatter(raw: string): ParsedDocFrontmatter {
  const norm = normalizeLf(raw);
  const match = norm.match(FM_RE);
  if (!match) {
    return { hasFrontmatter: false, yaml: null, body: norm, title: "", summary: "", type: "knowledge", tags: [], visibility: "public", published: undefined, aiLevel: "AI-2", series: "", seriesOrder: null, hall: "", domain: "" };
  }
  const yaml = match[1];
  const rawPub = readScalar(yaml, "published");
  const published = rawPub === "false" ? false : rawPub === "true" ? true : undefined;
  const rawOrder = readScalar(yaml, "seriesOrder");
  const orderNum = rawOrder !== undefined && rawOrder !== "" ? Number(rawOrder) : NaN;
  return {
    hasFrontmatter: true, yaml, body: match[2].replace(/^\n/, ""),
    title: readScalar(yaml, "title") ?? "", summary: readScalar(yaml, "summary") ?? "",
    type: readScalar(yaml, "type") ?? "knowledge", tags: readTags(yaml),
    visibility: resolveVisibility({ visibility: readScalar(yaml, "visibility"), published }), published,
    aiLevel: readAiPolicy(yaml).level,
    series: readScalar(yaml, "series") ?? "", seriesOrder: Number.isFinite(orderNum) ? orderNum : null,
    hall: readScalar(yaml, "hall") ?? "", domain: readScalar(yaml, "domain") ?? "",
  };
}

export function updateDocFrontmatter(raw: string, patch: FrontmatterPatch): string {
  const parsed = parseDocFrontmatter(raw);
  const nextBody = patch.body !== undefined ? sanitizeMarkdownBody(patch.body) : parsed.body;
  let yaml = parsed.yaml;
  const hasMeta = patch.title !== undefined || patch.summary !== undefined || patch.type !== undefined || patch.hall !== undefined || patch.visibility !== undefined || patch.aiLevel !== undefined || patch.tags !== undefined || patch.updated !== undefined || patch.series !== undefined || patch.seriesOrder !== undefined;
  if (yaml === null) {
    if (!hasMeta) return nextBody;
    yaml = `title: ${quoteFrontmatterText(patch.title ?? "")}`;
  }
  if (patch.title !== undefined) yaml = replaceKeyLines(yaml, "title", [`title: ${quoteFrontmatterText(patch.title)}`]);
  if (patch.summary !== undefined) yaml = replaceKeyLines(yaml, "summary", [`summary: ${quoteFrontmatterText(patch.summary)}`]);
  if (patch.type !== undefined) yaml = replaceKeyLines(yaml, "type", [`type: ${patch.type.trim() || "knowledge"}`]);
  if (patch.hall !== undefined) yaml = replaceKeyLines(yaml, "hall", patch.hall.trim() ? [`hall: ${patch.hall.trim()}`] : null);
  if (patch.updated !== undefined) yaml = replaceKeyLines(yaml, "updated", [`updated: ${patch.updated}`]);
  if (patch.tags !== undefined) yaml = replaceKeyLines(yaml, "tags", [`tags: [${patch.tags.map(quoteFrontmatterText).join(", ")}]`]);
  if (patch.series !== undefined) yaml = replaceKeyLines(yaml, "series", patch.series ? [`series: ${quoteFrontmatterText(patch.series)}`] : null);
  if (patch.seriesOrder !== undefined) yaml = replaceKeyLines(yaml, "seriesOrder", patch.seriesOrder !== null && Number.isFinite(patch.seriesOrder) ? [`seriesOrder: ${patch.seriesOrder}`] : null);
  if (patch.visibility !== undefined) yaml = replaceKeyLines(replaceKeyLines(yaml, "published", null), "visibility", [`visibility: ${patch.visibility}`]);
  if (patch.aiLevel !== undefined) {
    const { reasonLine } = readAiPolicy(yaml);
    const readable = patch.aiLevel !== "AI-1";
    const citable = patch.aiLevel !== "AI-1";
    const actionable = patch.aiLevel === "AI-4";
    yaml = replaceKeyLines(yaml, "aiUsePolicy", [
      "aiUsePolicy:", `  level: ${patch.aiLevel}`, `  readable: ${readable}`, `  citable: ${citable}`, `  actionable: ${actionable}`,
      ...(reasonLine ? [reasonLine] : []),
    ]);
  }
  return `---\n${yaml.trimEnd()}\n---\n\n${nextBody}`;
}
