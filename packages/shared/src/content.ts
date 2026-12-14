/**
 * 内容 frontmatter 契约、可见性、发布门禁与 wiki 内链解析（纯函数，无 IO）。
 */

export type ContentVisibility = 'public' | 'draft' | 'private';

export const CONTENT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidContentSlug(slug: string): boolean {
  return CONTENT_SLUG_RE.test(slug);
}

/** 唯一跨 OS 换行归一化函数：CRLF / CR → LF，避免哈希在 Windows 与 POSIX 间漂移 */
export function normalizeLf(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function asDateString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? value.trim() : '';
}

export interface AiUsePolicy {
  level: string;
  readable: boolean;
  citable: boolean;
  actionable: boolean;
  reason: string;
}

export interface ContentResource {
  name: string;
  url: string;
  type: string;
  description: string;
}

export interface GeneratedContentItem {
  slug: string;
  title: string;
  date: string;
  updated: string;
  author: string;
  type: string;
  form: string;
  domain: string;
  intent: string;
  valueMode: string;
  status: string;
  summary: string;
  body: string;
  tags: string[];
  level: string;
  emoji: string;
  image: string;
  url: string;
  visibility: ContentVisibility;
  published: boolean;
  versionCount: number;
  revisedAt: string;
  hall: string;
  series: string;
  seriesOrder: number | null;
  related: string[];
  aiUsePolicy: AiUsePolicy;
  resources: ContentResource[];
}

export interface GeneratedContent {
  generatedAt?: string;
  items?: GeneratedContentItem[];
}

export function getBrowseItems(items: readonly GeneratedContentItem[]): GeneratedContentItem[] {
  return items.filter((item) => isBrowsePostType(item.type));
}

export const PUBLISHED_POST_REQUIRED_FIELDS = [
  'form',
  'domain',
  'intent',
  'valueMode',
  'aiUsePolicy',
  'updated',
  'summary',
] as const;

export type PublishedPostRequiredField = (typeof PUBLISHED_POST_REQUIRED_FIELDS)[number];

/** 返回缺失/为空的必需字段（空数组即通过）；判空口径与 check-content-fields 一致 */
export function missingPublishedPostFields(
  data: Record<string, unknown>,
): PublishedPostRequiredField[] {
  return PUBLISHED_POST_REQUIRED_FIELDS.filter((field) => {
    const v = data[field];
    return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  });
}

/** 解析 visibility：显式优先，否则 published=false → draft，默认 public */
export function resolveVisibility(data: {
  visibility?: unknown;
  published?: unknown;
}): ContentVisibility {
  if (data.visibility === 'public' || data.visibility === 'draft' || data.visibility === 'private') {
    return data.visibility;
  }
  return data.published === false ? 'draft' : 'public';
}

export const PUBLIC_SUMMARY_PLACEHOLDER = '把一个真实问题拆开，给出可以立刻开始的最小行动。';

/** 除 `tool`（资源工具卡）外，其余文章类型一律进入 `/posts` 列表与订阅源。 */
export function isBrowsePostType(type: string): boolean {
  return type.trim().toLowerCase() !== 'tool';
}

function isValidPostDate(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value !== 'string' || !value.trim()) return false;
  return !Number.isNaN(new Date(value.trim()).getTime());
}

export interface PublishValidationResult {
  ok: boolean;
  missing: PublishedPostRequiredField[];
  issues: string[];
}

/** 发布门禁单一契约：API preflight 与站内发布共用，确保产出物天然满足构建与 GEO 门禁。 */
export function validatePublishablePost(input: {
  slug: string;
  frontmatter: Record<string, unknown>;
  existingPublicSummaries?: ReadonlyMap<string, string>;
}): PublishValidationResult {
  const fm = input.frontmatter;
  const missing = missingPublishedPostFields(fm);
  const issues: string[] = [];

  if (resolveVisibility(fm) !== 'public') {
    issues.push('内容可见性必须为 public');
  }
  if (!isValidPostDate(fm.updated) && !isValidPostDate(fm.date)) {
    issues.push('updated 或 date 必须是有效日期');
  } else if (fm.date !== undefined && fm.date !== null && String(fm.date).trim() !== '' && !isValidPostDate(fm.date)) {
    issues.push('date 格式无效');
  }
  const policy = fm.aiUsePolicy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) || typeof (policy as { level?: unknown }).level !== 'string' || !(policy as { level: string }).level.trim()) {
    issues.push('aiUsePolicy.level 不能为空');
  }
  const summary = typeof fm.summary === 'string' ? fm.summary.trim() : '';
  if (summary === PUBLIC_SUMMARY_PLACEHOLDER) {
    issues.push('summary 不能使用占位模板文案');
  }
  const postType = typeof fm.type === 'string' ? fm.type : 'knowledge';
  if (summary && isBrowsePostType(postType) && input.existingPublicSummaries) {
    const conflictSlug = input.existingPublicSummaries.get(summary);
    if (conflictSlug && conflictSlug !== input.slug) {
      issues.push(`summary 与公开文章「${conflictSlug}」重复，会导致站点构建门禁失败`);
    }
  }
  return { ok: missing.length === 0 && issues.length === 0, missing, issues };
}

export type WikiLinkResolver = (slug: string) => string | undefined;

/** 每次返回新 RegExp 实例：带 /g 标志有 lastIndex 状态，不可跨调用共享。 */
export const WIKI_LINK_SOURCE = '\\[\\[([^\\]|\\n]+)(?:\\|([^\\]\\n]+))?\\]\\]';

export function wikiLinkPattern(): RegExp {
  return new RegExp(WIKI_LINK_SOURCE, 'g');
}

export interface ExpandWikiLinksOptions {
  unresolvedHtml?: boolean;
  /** 无显式 `|别名` 且命中目标时，回查目标文章标题作为显示文本。 */
  resolveLabel?: (slug: string) => string | undefined;
}

const WIKI_HTML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function expandWikiLinks(
  markdown: string,
  resolveHref: WikiLinkResolver,
  options?: ExpandWikiLinksOptions,
): string {
  return markdown.replace(
    wikiLinkPattern(),
    (full, rawSlug: string, rawLabel?: string) => {
      const slug = rawSlug.trim();
      const explicitLabel = rawLabel !== undefined ? rawLabel.trim() : undefined;
      if (!slug || (explicitLabel !== undefined && !explicitLabel)) return full;
      const href = resolveHref(slug);
      if (!href) {
        const fallbackLabel = explicitLabel ?? slug;
        if (options?.unresolvedHtml) {
          const safe = fallbackLabel.replace(/[&<>"']/g, (ch) => WIKI_HTML_ESCAPE[ch]!);
          return `<span class="wikilink-unresolved" title="待写词条">${safe}</span>`;
        }
        return fallbackLabel;
      }
      const label = explicitLabel ?? (options?.resolveLabel?.(slug)?.trim() || slug);
      return `[${label}](${href})`;
    },
  );
}
