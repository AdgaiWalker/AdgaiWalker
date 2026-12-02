/**
 * 站内助手 Run 合同 v1（纯函数层，无 React / 无 IO）。
 */

export interface AssistantCitation {
  slug: string;
}

export interface AssistantTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}

export const DEGRADE_REASONS = [
  'ai-disabled',
  'budget-exceeded',
  'timeout',
  'client-abort',
  'queue-full',
  'queue-deadline',
  'bad-output',
  'deployment-disabled',
  'snapshot-unavailable',
  'content-not-citable',
  'runtime-error',
] as const;

export type DegradeReason = (typeof DEGRADE_REASONS)[number];

export interface NextStepAction {
  nextStep: string;
  bucketId?: string;
  bucketLabel?: string;
  triggers?: string[];
  quickReplies?: string[];
  suggestedSlug?: string | null;
  suggestedTitle?: string | null;
}

export interface AssistantRunResult {
  answer: string;
  citations: AssistantCitation[];
  sessionId: string;
  turnId?: string | null;
  aiUsedFlag: boolean;
  elapsedMs: number;
  usage?: AssistantTokenUsage;
  firstChunkMs?: number;
  queueWaitMs?: number;
  degradeReason?: DegradeReason | null;
  partial?: boolean;
  nextStep?: NextStepAction | null;
  quickReplies?: string[];
}

export interface AiAssistantOutput {
  answer: string;
  citations: AssistantCitation[];
}

export const ASSISTANT_ANSWER_MIN_LENGTH = 4;
export const ASSISTANT_ANSWER_MAX_LENGTH = 1200;
export const ASSISTANT_MAX_CITATIONS = 3;
export const ASSISTANT_BODY_MIN_LENGTH = 2;

export function isValidAssistantBody(body: string): boolean {
  return body.trim().length >= ASSISTANT_BODY_MIN_LENGTH;
}

const MARKDOWN_LINK_RE = /\[([^\]]+)\]\([^)]*\)/g;

/** 折叠 markdown 链接为文字、去尖括号；singleLine=true 时压平全部空白，否则只压多余空行。 */
export function sanitizePlainText(raw: string, singleLine = false): string {
  const base = raw.replace(MARKDOWN_LINK_RE, '$1').replace(/[<>]/g, '');
  if (singleLine) return base.replace(/\s+/g, ' ').trim();
  return base.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

export function sanitizeAnswerText(raw: string): string {
  return sanitizePlainText(raw, false);
}

const JSON_ESCAPES: Record<string, string> = { n: '\n', '"': '"', '\\': '\\', r: '', t: '\t' };

export function extractStreamedJsonField(buffer: string, fieldName: string): string {
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startMatch = buffer.match(new RegExp(`"${escaped}"\\s*:\\s*"`));
  if (!startMatch || startMatch.index === undefined) return '';
  let i = startMatch.index + startMatch[0].length;
  let out = '';
  while (i < buffer.length) {
    const ch = buffer[i]!;
    if (ch === '\\' && i + 1 < buffer.length) {
      const next = buffer[i + 1]!;
      out += JSON_ESCAPES[next] ?? ch + next;
      i += 2;
      continue;
    }
    if (ch === '"') break;
    out += ch;
    i += 1;
  }
  return out;
}

export const extractStreamedAnswer = (buffer: string): string => extractStreamedJsonField(buffer, 'answer');
export const extractStreamedNextStep = (buffer: string): string => extractStreamedJsonField(buffer, 'nextStep');

function extractCitationSlugs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const slugs: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') slugs.push(entry);
    else if (entry && typeof entry === 'object' && typeof (entry as { slug?: unknown }).slug === 'string') {
      slugs.push((entry as { slug: string }).slug);
    }
  }
  return slugs;
}

const tryParseJson = (candidate: string): unknown | null => {
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
};

/** 尽力从文本提取 JSON 对象（整串 → markdown 围栏 → 首尾大括号）。 */
export function extractJsonObject(text: string): unknown | null {
  const trimmed = text.trim();
  const direct = tryParseJson(trimmed);
  if (direct !== null) return direct;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) {
    const inner = tryParseJson(fenced[1].trim());
    if (inner !== null) return inner;
  }

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    return tryParseJson(trimmed.slice(start, end + 1));
  }
  return null;
}

/** 从未知输入提取并校验为普通对象；字符串先经 extractJsonObject 解析。 */
export function coerceJsonRecord(raw: unknown): Record<string, unknown> | null {
  const candidate = typeof raw === 'string' ? extractJsonObject(raw) : raw;
  return candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : null;
}

export type AssistantOutputDiagnosis =
  | { ok: true; value: AiAssistantOutput }
  | { ok: false; reason: string; preview: string };

export function diagnoseAssistantOutput(
  raw: unknown,
  citableSlugs: ReadonlySet<string>,
): AssistantOutputDiagnosis {
  const preview = (typeof raw === 'string' ? raw : (JSON.stringify(raw) ?? String(raw ?? ''))).slice(0, 200);
  const obj = coerceJsonRecord(raw);
  if (!obj) {
    const reason = typeof raw === 'string' ? '无法从输出中提取 JSON 对象' : '输出不是对象（既不是 JSON，也不是 JSON 字符串）';
    return { ok: false, reason, preview };
  }
  if (typeof obj.answer !== 'string') {
    return { ok: false, reason: '缺 answer 字段（或不是字符串）', preview };
  }
  const answer = sanitizeAnswerText(obj.answer);
  if (answer.length < ASSISTANT_ANSWER_MIN_LENGTH) {
    return { ok: false, reason: `answer 过短（${answer.length} < ${ASSISTANT_ANSWER_MIN_LENGTH}）`, preview };
  }
  if (answer.length > ASSISTANT_ANSWER_MAX_LENGTH) {
    return { ok: false, reason: `answer 过长（${answer.length} > ${ASSISTANT_ANSWER_MAX_LENGTH}）`, preview };
  }

  const seen = new Set<string>();
  const citations: AssistantCitation[] = [];
  for (const slug of extractCitationSlugs(obj.citations)) {
    if (!citableSlugs.has(slug) || seen.has(slug)) continue;
    seen.add(slug);
    citations.push({ slug });
    if (citations.length >= ASSISTANT_MAX_CITATIONS) break;
  }
  return { ok: true, value: { answer, citations } };
}
