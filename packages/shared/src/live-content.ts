/**
 * 公开内容秒级生效层契约与纯投影函数（R2 Live Content v1）。
 * 供 scripts/generate-content、apps/api R2 推送器与 apps/web 浏览器端热同步共用，
 * 保证静态预渲染与 R2 增量层的数据结构、排序与新旧判定完全一致。
 */
import {
  asDateString,
  resolveVisibility,
  type AiUsePolicy,
  type ContentResource,
  type GeneratedContentItem,
} from './content.js';
import type { ProjectedArticleVersion } from './article-version.js';
import type { GeneratedTranslationItem, SecondaryLocale } from './i18n.js';
import { extractFirstMediaPreview } from './media.js';
import { resolveMilestoneRevisedAt } from './post-chrono.js';
import { normalizeLegacyBody } from './public-snapshot.js';
import { SITE_AUTHOR } from './site-identity.js';
import { extractSummaryFromRaw } from './social-share.js';

export const LIVE_CONTENT_ORIGIN = 'https://media.iwalk.pro';
export const LIVE_CONTENT_META_SCHEMA = 'walker-live-meta/v1';
export const LIVE_CONTENT_INDEX_SCHEMA = 'walker-live-index/v1';
export const LIVE_CONTENT_BODIES_SCHEMA = 'walker-live-bodies/v1';
export const LIVE_TRANSLATIONS_SCHEMA = 'walker-live-translations/v1';

export const LIVE_CONTENT_KEYS = {
  meta: 'live/meta.json',
  index: 'live/content-index.json',
  bodies: 'live/content-bodies.json',
  translations: (locale: SecondaryLocale) => `live/content-i18n-${locale}.json`,
} as const;

export interface LiveContentMetaPayload {
  schema: typeof LIVE_CONTENT_META_SCHEMA;
  revision: string;
  commitAt: string;
  generatedAt: string;
  /** 最近提交祖先链（含 revision 自身），用于时钟无关的严格单调版本判定。 */
  recentCommits: string[];
  indexHash: string;
  bodiesHash: string;
  translationsHashes: Partial<Record<SecondaryLocale, string>>;
}

export interface LiveContentIndexItem extends GeneratedContentItem {
  readingMinutes?: number;
}

export interface LiveContentIndexPayload {
  schema: typeof LIVE_CONTENT_INDEX_SCHEMA;
  revision: string;
  commitAt: string;
  generatedAt: string;
  items: LiveContentIndexItem[];
}

export interface LiveContentBodiesPayload {
  schema: typeof LIVE_CONTENT_BODIES_SCHEMA;
  revision: string;
  commitAt: string;
  generatedAt: string;
  bodies: Record<string, string>;
}

export interface LiveTranslationsPayload {
  schema: typeof LIVE_TRANSLATIONS_SCHEMA;
  locale: SecondaryLocale;
  revision: string;
  commitAt: string;
  generatedAt: string;
  items: GeneratedTranslationItem[];
}

const HALL_IDS = new Set(['condition', 'kit', 'lab', 'showcase', 'exchange']);

export function inferContentHall(input: {
  hall?: string;
  type?: string;
  form?: string;
  series?: string;
}): string {
  const explicit = (input.hall ?? '').trim();
  if (HALL_IDS.has(explicit)) return explicit;
  const type = (input.type ?? '').trim();
  const form = (input.form ?? '').trim();
  if (type === 'idea' || type === 'project') return 'showcase';
  if (type === 'learn' || type === 'tool') return 'kit';
  if (form === 'tutorial') return 'condition';
  if (form === 'resource') return 'kit';
  return 'lab';
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x): x is string => typeof x === 'string')
    .map((s) => s.trim())
    .filter(Boolean);
}

function asSeriesOrder(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asAiUsePolicy(value: unknown): AiUsePolicy {
  const policy = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    level: typeof policy.level === 'string' ? policy.level.trim() : '',
    readable: policy.readable === true,
    citable: policy.citable === true,
    actionable: policy.actionable === true,
    reason: typeof policy.reason === 'string' ? policy.reason.trim() : '',
  };
}

function asResources(value: unknown): ContentResource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const resource = entry as Record<string, unknown>;
    if (typeof resource.name !== 'string' || typeof resource.url !== 'string') return [];
    return [{
      name: resource.name.trim(),
      url: resource.url.trim(),
      type: typeof resource.type === 'string' ? resource.type.trim() : '',
      description: typeof resource.description === 'string' ? resource.description.trim() : '',
    }];
  });
}

/**
 * 将单篇公开文章的 frontmatter + 正文投影为标准 GeneratedContentItem。
 * 若 visibility !== 'public' 返回 null（绝不泄露草稿或私密文章）。
 */
export function projectPublicContentItem(input: {
  slug: string;
  raw: string;
  data: Record<string, unknown>;
  content: string;
  versions?: readonly ProjectedArticleVersion[];
}): GeneratedContentItem | null {
  const { slug, raw, data, content } = input;
  const visibility = resolveVisibility(data);
  if (visibility !== 'public') return null;

  const body = normalizeLegacyBody(content);
  const versions = input.versions ?? [];
  const type = String(data.type || 'knowledge');
  return {
    slug,
    title: typeof data.title === 'string' ? data.title : slug,
    date: asDateString(data.date) || asDateString(data.updated),
    updated: asDateString(data.updated) || asDateString(data.date),
    author:
      typeof data.author === 'string' && data.author.trim()
        ? data.author.trim()
        : SITE_AUTHOR.name,
    type,
    form: typeof data.form === 'string' ? data.form.trim() : '',
    domain: typeof data.domain === 'string' ? data.domain.trim() : '',
    intent: typeof data.intent === 'string' ? data.intent.trim() : '',
    valueMode: typeof data.valueMode === 'string' ? data.valueMode.trim() : '',
    status: data.status ? String(data.status) : '',
    summary: String(data.summary || data.description || '').trim() || extractSummaryFromRaw(raw),
    body,
    tags: asStringArray(data.tags),
    level: data.level ? String(data.level) : '',
    emoji: data.emoji ? String(data.emoji) : '',
    image:
      typeof data.image === 'string' && data.image.trim()
        ? data.image.trim()
        : extractFirstMediaPreview(body),
    url: typeof data.url === 'string' ? data.url.trim() : '',
    visibility,
    published: true,
    versionCount: versions.length,
    revisedAt: resolveMilestoneRevisedAt(versions),
    hall: inferContentHall({
      hall: typeof data.hall === 'string' ? data.hall : undefined,
      type,
      form: typeof data.form === 'string' ? data.form : undefined,
      series: data.series ? String(data.series).trim() : undefined,
    }),
    series: data.series ? String(data.series).trim() : '',
    seriesOrder: asSeriesOrder(data.seriesOrder),
    related: asStringArray(data.related),
    aiUsePolicy: asAiUsePolicy(data.aiUsePolicy),
    resources: asResources(data.resources),
  };
}

/** 从完整文章对象剥离正文并计算阅读分钟数，生成索引条目。 */
export function toLiveIndexItem(doc: GeneratedContentItem): LiveContentIndexItem {
  const { body, ...meta } = doc;
  return {
    ...meta,
    body: '',
    readingMinutes: Math.max(1, Math.ceil(body.replace(/\s+/g, '').length / 400)),
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function isValidLiveContentMetaPayload(value: unknown): value is LiveContentMetaPayload {
  if (!isObjectRecord(value)) return false;
  if (value.schema !== LIVE_CONTENT_META_SCHEMA) return false;
  if (typeof value.revision !== 'string' || !value.revision.trim()) return false;
  if (typeof value.commitAt !== 'string' || typeof value.generatedAt !== 'string') return false;
  if (!Array.isArray(value.recentCommits) || !value.recentCommits.every((s) => typeof s === 'string')) return false;
  if (typeof value.indexHash !== 'string' || typeof value.bodiesHash !== 'string') return false;
  if (!isObjectRecord(value.translationsHashes)) return false;
  return Object.values(value.translationsHashes).every((v) => typeof v === 'string');
}

export function isValidLiveContentIndexPayload(value: unknown): value is LiveContentIndexPayload {
  if (!isObjectRecord(value)) return false;
  if (value.schema !== LIVE_CONTENT_INDEX_SCHEMA) return false;
  if (typeof value.revision !== 'string' || !value.revision.trim()) return false;
  if (typeof value.commitAt !== 'string' || typeof value.generatedAt !== 'string') return false;
  if (!Array.isArray(value.items)) return false;
  return value.items.every(
    (entry) =>
      isObjectRecord(entry) &&
      typeof entry.slug === 'string' &&
      entry.slug.length > 0 &&
      typeof entry.title === 'string' &&
      typeof entry.type === 'string' &&
      entry.visibility === 'public',
  );
}

export function isValidLiveContentBodiesPayload(value: unknown): value is LiveContentBodiesPayload {
  if (!isObjectRecord(value)) return false;
  if (value.schema !== LIVE_CONTENT_BODIES_SCHEMA) return false;
  if (typeof value.revision !== 'string' || !value.revision.trim()) return false;
  if (!isObjectRecord(value.bodies)) return false;
  return Object.values(value.bodies).every((v) => typeof v === 'string');
}

export function isValidLiveTranslationsPayload(value: unknown): value is LiveTranslationsPayload {
  if (!isObjectRecord(value)) return false;
  if (value.schema !== LIVE_TRANSLATIONS_SCHEMA) return false;
  if (typeof value.locale !== 'string' || typeof value.revision !== 'string' || !value.revision.trim()) return false;
  if (!Array.isArray(value.items)) return false;
  return value.items.every(
    (entry) =>
      isObjectRecord(entry) &&
      typeof entry.slug === 'string' &&
      typeof entry.title === 'string' &&
      typeof entry.body === 'string',
  );
}

/**
 * 判断 R2 实时快照是否严格比当前前端已加载版本更新（满足反自反、非对称的严格偏序）：
 * 1) 同一 commit（revision 相等）→ false；
 * 2) 若一方出现在另一方的 Git 祖先链 recentCommits 中，100% 时钟无关地给出严格偏序结果（解决同秒提交/构建时间漂移反例）；
 * 3) 超出祖先窗口时退回比较 commitAt；仅当缺失 commitAt 时才比较 generatedAt。
 */
export function isLiveRevisionNewer(
  live: { revision: string; commitAt?: string; generatedAt?: string; recentCommits?: readonly string[] },
  current: {
    revision?: string | null;
    commitAt?: string | null;
    generatedAt?: string | null;
    recentCommits?: readonly string[] | null;
  },
): boolean {
  const liveRev = live.revision.trim();
  if (!liveRev) return false;
  const curRev = current.revision?.trim() || '';
  if (curRev && liveRev === curRev) return false;

  // 时钟无关的 Git 祖先链判定（即便同一秒两次提交或 Vercel 构建时间晚于下一次提交，也能精确分出新旧）
  if (curRev && live.recentCommits?.includes(curRev)) return true;
  if (current.recentCommits?.includes(liveRev)) return false;

  const liveCommitMs = live.commitAt ? Date.parse(live.commitAt) : Number.NaN;
  const curCommitMs = current.commitAt ? Date.parse(current.commitAt) : Number.NaN;
  if (Number.isFinite(liveCommitMs) && Number.isFinite(curCommitMs)) {
    if (liveCommitMs > curCommitMs) return true;
    if (liveCommitMs < curCommitMs) return false;
    return false;
  }

  const liveGenMs = live.generatedAt ? Date.parse(live.generatedAt) : Number.NaN;
  const curGenMs = current.generatedAt ? Date.parse(current.generatedAt) : Number.NaN;
  if (Number.isFinite(liveGenMs) && Number.isFinite(curGenMs)) {
    return liveGenMs > curGenMs;
  }

  return !curRev;
}
