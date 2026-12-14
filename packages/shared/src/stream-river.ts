/**
 * Stream–River 生态共同契约（stream-river/v1）：
 * 个人博客（水流 / Stream，如 iwalk.pro）与 Goodloop（大河 / River，goodloop.si）的双向互认与汇流协议。
 * 零 IO / 零框架依赖，供 Walker 与 Goodloop 两端构建期、服务端与浏览器严格对齐。
 */
import { SITE_ORIGIN, SITE_TITLE } from './site-identity.js';

export const STREAM_RIVER_CONTRACT_VERSION = 'stream-river/v1' as const;
export const RIVER_MANIFEST_WELL_KNOWN_PATH = '/.well-known/river.json' as const;

export const GOODLOOP_RIVER_ID = 'goodloop' as const;
export const GOODLOOP_RIVER_ORIGIN = 'https://goodloop.si' as const;
export const IWALK_STREAM_ID = 'iwalk' as const;

const STREAM_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const STREAM_SLUG_RE = /^[a-z0-9][\w-]*(?:\/[\w-]+)*$/i;

export interface StreamIdentity {
  id: string;
  name: string;
  origin: string;
  manifestUrl: string;
  postUrlTemplate: string;
  feedUrl?: string;
  llmsUrl?: string;
}

export type StreamContentFormat = 'portable-markdown/v1' | 'gfm' | 'html';

export interface RiverLocaleMeta {
  docBaseUrl: string;
  groupTitles?: Record<string, string>;
}

export interface RiverIdentity {
  id: string;
  name: string;
  origin: string;
  manifestUrl: string;
  docBase?: string;
  llmsUrl?: string;
  studioUrl?: string;
  embedUrl?: string;
  locales?: Record<string, RiverLocaleMeta>;
}

export interface StreamArticleTranslation {
  locale: string;
  htmlLang: string;
  title: string;
  url: string;
  rawMdUrl?: string;
  contentUrl?: string;
  sha256?: string;
  updated?: string;
}

export interface StreamArticleItem {
  slug: string;
  title: string;
  summary: string;
  url: string;
  rawMdUrl: string;
  contentFormat?: StreamContentFormat;
  contentUrl?: string;
  contentSha256?: string;
  sha256: string;
  lang: string;
  date: string;
  updated: string;
  tags: string[];
  citable: boolean;
  translations?: StreamArticleTranslation[];
}

export interface RiverConfluence {
  doc: string;
  title: string;
  url: string;
  groupId: string;
  groupTitle: string;
  groupPath: string[];
  source: string;
  streamId: string;
  slug: string;
  sourcePublic?: boolean;
  sourceUrl: string | null;
}

export interface StreamManifest {
  contract: typeof STREAM_RIVER_CONTRACT_VERSION;
  role: 'stream';
  stream: StreamIdentity;
  river: RiverIdentity;
  items?: StreamArticleItem[];
  updatedAt?: string;
}

export interface RiverManifest {
  contract: typeof STREAM_RIVER_CONTRACT_VERSION;
  role: 'river';
  river: RiverIdentity;
  streams: StreamIdentity[];
  confluences: RiverConfluence[];
  updatedAt?: string;
}

export interface ParsedStreamSource {
  streamId: string;
  slug: string;
}

export function isValidStreamId(id: string): boolean {
  return STREAM_ID_RE.test(id);
}

/** 解析通用支流坐标 `<streamId>:<slug>`（例如 `iwalk:ferry-theory`，支持未来接入多条水流）。 */
export function parseStreamSource(source?: string | null): ParsedStreamSource | null {
  if (typeof source !== 'string') return null;
  const trimmed = source.trim();
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) return null;
  const streamId = trimmed.slice(0, colonIdx).trim();
  const slug = trimmed.slice(colonIdx + 1).trim();
  if (!STREAM_ID_RE.test(streamId) || !STREAM_SLUG_RE.test(slug) || slug.includes('..')) {
    return null;
  }
  return { streamId, slug };
}

export function formatStreamSource(streamId: string, slug: string): string {
  return `${streamId.trim()}:${slug.trim()}`;
}

export function buildStreamPostUrl(
  stream: Pick<StreamIdentity, 'origin' | 'postUrlTemplate'>,
  slug: string,
): string {
  const encoded = slug.split('/').map(encodeURIComponent).join('/');
  if (stream.postUrlTemplate.includes('{slug}')) {
    return stream.postUrlTemplate.replace('{slug}', encoded);
  }
  return `${stream.origin.replace(/\/+$/, '')}/posts/${encoded}`;
}

export function buildIwalkStreamManifest(options?: {
  streamOrigin?: string;
  riverOrigin?: string;
  items?: StreamArticleItem[];
  updatedAt?: string;
}): StreamManifest {
  const streamOrigin = (options?.streamOrigin || SITE_ORIGIN).replace(/\/+$/, '');
  const riverOrigin = (options?.riverOrigin || GOODLOOP_RIVER_ORIGIN).replace(/\/+$/, '');
  return {
    contract: STREAM_RIVER_CONTRACT_VERSION,
    role: 'stream',
    stream: {
      id: IWALK_STREAM_ID,
      name: SITE_TITLE,
      origin: streamOrigin,
      manifestUrl: `${streamOrigin}${RIVER_MANIFEST_WELL_KNOWN_PATH}`,
      postUrlTemplate: `${streamOrigin}/posts/{slug}`,
      feedUrl: `${streamOrigin}/feed.json`,
      llmsUrl: `${streamOrigin}/llms.txt`,
    },
    river: {
      id: GOODLOOP_RIVER_ID,
      name: 'Goodloop',
      origin: riverOrigin,
      manifestUrl: `${riverOrigin}${RIVER_MANIFEST_WELL_KNOWN_PATH}`,
      docBase: 'start',
      llmsUrl: `${riverOrigin}/llms.txt`,
    },
    items: options?.items ?? [],
    ...(options?.updatedAt ? { updatedAt: options.updatedAt } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isSafeHttpsUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value.trim());
}

const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

export function isValidStreamManifest(value: unknown): value is StreamManifest {
  if (!isPlainRecord(value)) return false;
  if (value.contract !== STREAM_RIVER_CONTRACT_VERSION || value.role !== 'stream') return false;
  if (!isPlainRecord(value.stream) || !isSafeHttpsUrl(value.stream.origin)) return false;
  if (!isPlainRecord(value.river) || !isSafeHttpsUrl(value.river.origin)) return false;
  if (value.items !== undefined) {
    if (!Array.isArray(value.items)) return false;
    const itemsOk = value.items.every(
      (entry) =>
        isPlainRecord(entry) &&
        typeof entry.slug === 'string' &&
        entry.slug.length > 0 &&
        typeof entry.title === 'string' &&
        entry.title.length > 0 &&
        typeof entry.summary === 'string' &&
        isSafeHttpsUrl(entry.url) &&
        isSafeHttpsUrl(entry.rawMdUrl) &&
        typeof entry.sha256 === 'string' &&
        SHA256_DIGEST_RE.test(entry.sha256) &&
        typeof entry.lang === 'string' &&
        entry.lang.length > 0 &&
        typeof entry.citable === 'boolean' &&
        Array.isArray(entry.tags) &&
        entry.tags.every((tag) => typeof tag === 'string') &&
        (entry.contentUrl === undefined || isSafeHttpsUrl(entry.contentUrl)) &&
        (entry.contentSha256 === undefined ||
          (typeof entry.contentSha256 === 'string' && SHA256_DIGEST_RE.test(entry.contentSha256))),
    );
    if (!itemsOk) return false;
  }
  return true;
}

export function isValidRiverManifest(value: unknown): value is RiverManifest {
  if (!isPlainRecord(value)) return false;
  if (value.contract !== STREAM_RIVER_CONTRACT_VERSION || value.role !== 'river') return false;
  if (!isPlainRecord(value.river) || !isSafeHttpsUrl(value.river.origin)) return false;
  if (!Array.isArray(value.streams) || !Array.isArray(value.confluences)) return false;
  return value.confluences.every(
    (entry) =>
      isPlainRecord(entry) &&
      typeof entry.doc === 'string' &&
      entry.doc.length > 0 &&
      typeof entry.title === 'string' &&
      isSafeHttpsUrl(entry.url) &&
      typeof entry.groupId === 'string' &&
      typeof entry.groupTitle === 'string' &&
      Array.isArray(entry.groupPath) &&
      entry.groupPath.every((p) => typeof p === 'string') &&
      typeof entry.source === 'string' &&
      typeof entry.streamId === 'string' &&
      typeof entry.slug === 'string',
  );
}

/** 在大河清单中查找指定支流文章对应的汇流章节（零耦合反向感知）。 */
export function findRiverConfluenceForStreamSlug(
  manifest: RiverManifest,
  streamId: string,
  slug: string,
): RiverConfluence | null {
  return (
    manifest.confluences.find((entry) => entry.streamId === streamId && entry.slug === slug) ?? null
  );
}

/** 按目标语言解析汇流链接与本地化路径（避免英文页混入中文路径或跳往中文大河页）。 */
export function resolveLocalizedConfluence(
  manifest: RiverManifest,
  confluence: RiverConfluence,
  locale: string,
): { url: string; groupPath: string[] } {
  const locMeta = manifest.river.locales?.[locale];
  if (!locMeta) {
    return { url: confluence.url, groupPath: confluence.groupPath };
  }
  const encodedDoc = confluence.doc.split('/').map(encodeURIComponent).join('/');
  const url = `${locMeta.docBaseUrl.replace(/\/+$/, '')}/${encodedDoc}`;
  const localizedGroup = locMeta.groupTitles?.[confluence.groupId];
  const groupPath = localizedGroup ? [localizedGroup] : confluence.groupPath;
  return { url, groupPath };
}
