/**
 * 富媒体契约、标准 Markdown 媒体语法、魔数校验与 MP4 faststart 字节检测（SSOT，零 IO / 零 UI 依赖）。
 *
 * 设计原则：
 * 1. 正文只落标准可降级 Markdown `![说明](url#w=...&h=...&d=...&poster=...)`，在任何阅读器均无乱码；
 * 2. 客户端与预渲染共用同一份 HTML 增强纯函数，确保 CLS=0、横竖画幅自适应、双图并排与外链惰性播放；
 * 3. 二进制魔数检测 + 内容寻址路径规范，拒绝伪装文件与路径穿越。
 */

export const LOCAL_MEDIA_URL_PREFIX = '/uploads/media/' as const;
export const LOCAL_MEDIA_FILENAME_RE = /^[a-f0-9]{16,64}\.(?:webp|png|jpg|jpeg|gif|avif)$/;
export const REMOTE_MEDIA_KEY_RE = /^media\/(?:images|videos|posters)\/[a-f0-9]{16,64}\.(?:webp|png|jpg|jpeg|gif|avif|mp4|webm|mov)$/;

export const MEDIA_MAX_LOCAL_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB（客户端压 WebP 后通常 < 300 KB）
export const MEDIA_MAX_REMOTE_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MEDIA_MAX_REMOTE_VIDEO_BYTES = 200 * 1024 * 1024; // 200 MB

export type MediaKind = 'image' | 'video';
export type MediaStorageMode = 'local' | 's3';

export interface MediaFragmentMeta {
  width?: number;
  height?: number;
  duration?: number;
  poster?: string;
  /** 作者在编辑器中手动拖拽的展示宽度百分比（25-99；100 或缺省表示默认宽度） */
  scale?: number;
}

export interface ParsedMediaUrl extends MediaFragmentMeta {
  rawUrl: string;
  cleanUrl: string;
  kind: MediaKind;
}

export interface ExternalVideoEmbed {
  provider: 'bilibili' | 'youtube';
  id: string;
  watchUrl: string;
  embedUrl: string;
  posterUrl?: string;
  scale?: number;
}

export interface MediaStorageConfigView {
  mode: MediaStorageMode;
  endpoint: string;
  region: string;
  bucket: string;
  publicBaseUrl: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  configLocation: string;
  localImageMaxBytes: number;
  remoteVideoMaxBytes: number;
}

export interface MediaStorageConfigInput {
  endpoint: string;
  region?: string;
  bucket: string;
  publicBaseUrl: string;
  accessKeyId: string;
  secretAccessKey?: string;
}

export interface MediaStorageTestResult {
  ok: boolean;
  mode: MediaStorageMode;
  latencyMs: number;
  detail: string;
}

export interface MediaUploadResult {
  url: string;
  storage: MediaStorageMode;
  sha256: string;
  mime: string;
  bytes: number;
  filename: string;
}

export interface MediaPresignRequest {
  kind: 'image' | 'video' | 'poster';
  sha256: string;
  mime: string;
  bytes: number;
}

export interface MediaPresignResponse {
  uploadUrl: string;
  publicUrl: string;
  key: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresInSec: number;
  /** true 表示内容寻址对象已在 R2 存在，前端可直接跳过 PUT 秒传复用 */
  alreadyExists?: boolean;
}

const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv)(?:$|\?)/i;
const SAFE_MEDIA_URL_RE = /^(?:https:\/\/|\/)/i;
const POSITIVE_INT_RE = /^[1-9]\d{0,4}$/;
const DURATION_RE = /^\d{1,5}(?:\.\d{1,2})?$/;

export function isSafeMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || /[\u0000-\u0020"'<>\\]/.test(trimmed)) return false;
  return SAFE_MEDIA_URL_RE.test(trimmed);
}

export function isVideoUrl(url: string): boolean {
  const withoutHash = url.split('#')[0] ?? url;
  return VIDEO_EXT_RE.test(withoutHash.trim());
}

/** 解析 Markdown 媒体 URL 中的标准元信息片段（#w=1200&h=800&d=32&poster=...）。 */
export function parseMediaUrl(rawUrl: string): ParsedMediaUrl {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  const cleanUrl = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const fragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
  const kind: MediaKind = isVideoUrl(cleanUrl) ? 'video' : 'image';
  const result: ParsedMediaUrl = { rawUrl: trimmed, cleanUrl, kind };

  if (!fragment) return result;
  const params = new URLSearchParams(fragment.replace(/\\&/g, '&'));
  const w = params.get('w');
  const h = params.get('h');
  const d = params.get('d');
  const poster = params.get('poster');
  const scale = params.get('scale');

  if (w && POSITIVE_INT_RE.test(w)) {
    const parsedW = Number(w);
    if (parsedW >= 16 && parsedW <= 16384) result.width = parsedW;
  }
  if (h && POSITIVE_INT_RE.test(h)) {
    const parsedH = Number(h);
    if (parsedH >= 16 && parsedH <= 16384) result.height = parsedH;
  }
  if (d && DURATION_RE.test(d)) {
    const parsedD = Number(d);
    if (Number.isFinite(parsedD) && parsedD > 0 && parsedD <= 86400) result.duration = Math.round(parsedD);
  }
  if (poster && isSafeMediaUrl(poster)) {
    result.poster = poster.trim();
  }
  if (scale && /^[1-9]\d{1,2}$/.test(scale)) {
    const parsedScale = Number(scale);
    if (parsedScale >= 25 && parsedScale < 100) result.scale = parsedScale;
  }
  return result;
}

/** 将媒体元数据稳定编码回标准 URL fragment，不污染路径或查询参数。 */
export function formatMediaUrl(cleanUrl: string, meta: MediaFragmentMeta = {}): string {
  const base = cleanUrl.split('#')[0]?.trim() ?? '';
  const params = new URLSearchParams();
  if (typeof meta.width === 'number' && Number.isFinite(meta.width) && meta.width >= 16) {
    params.set('w', String(Math.round(meta.width)));
  }
  if (typeof meta.height === 'number' && Number.isFinite(meta.height) && meta.height >= 16) {
    params.set('h', String(Math.round(meta.height)));
  }
  if (typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration > 0) {
    params.set('d', String(Math.round(meta.duration)));
  }
  if (meta.poster && isSafeMediaUrl(meta.poster)) {
    params.set('poster', meta.poster.trim());
  }
  if (typeof meta.scale === 'number' && Number.isFinite(meta.scale)) {
    const rounded = Math.round(meta.scale);
    if (rounded >= 25 && rounded < 100) {
      params.set('scale', String(rounded));
    }
  }
  const qs = params.toString();
  return qs ? `${base}#${qs}` : base;
}

export function formatMediaDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function mediaOrientation(width?: number, height?: number): 'portrait' | 'landscape' | 'square' | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  if (height > width * 1.08) return 'portrait';
  if (width > height * 1.08) return 'landscape';
  return 'square';
}

const BILIBILI_BV_RE = /^\/video\/(BV[0-9A-Za-z]{8,14})(?:\/|$)/;
const YOUTUBE_ID_RE = /^[0-9A-Za-z_-]{11}$/;

function parseHashScale(hash: string): number | undefined {
  if (!hash) return undefined;
  const params = new URLSearchParams(hash.replace(/^#/, '').replace(/\\&/g, '&'));
  const raw = params.get('scale');
  if (!raw || !/^[1-9]\d{1,2}$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return parsed >= 25 && parsed < 100 ? parsed : undefined;
}

/** 严格白名单识别 Bilibili / YouTube 公开视频链接，拒绝任意未知域名 iframe 注入。 */
export function parseExternalVideoUrl(rawUrl: string): ExternalVideoEmbed | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  const scale = parseHashScale(parsed.hash);

  if (host === 'www.bilibili.com' || host === 'bilibili.com' || host === 'm.bilibili.com') {
    const match = parsed.pathname.match(BILIBILI_BV_RE);
    if (!match) return null;
    const bvid = match[1]!;
    const p = parsed.searchParams.get('p');
    const pageNum = p && /^[1-9]\d{0,2}$/.test(p) ? p : '1';
    return {
      provider: 'bilibili',
      id: bvid,
      watchUrl: `https://www.bilibili.com/video/${bvid}${pageNum !== '1' ? `?p=${pageNum}` : ''}`,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}&page=${pageNum}&high_quality=1&danmaku=0&autoplay=1`,
      ...(scale ? { scale } : {}),
    };
  }

  if (host === 'youtu.be') {
    const id = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    if (!YOUTUBE_ID_RE.test(id)) return null;
    return {
      provider: 'youtube',
      id,
      watchUrl: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`,
      posterUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      ...(scale ? { scale } : {}),
    };
  }

  if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') {
    let id = '';
    if (parsed.pathname === '/watch') {
      id = parsed.searchParams.get('v') ?? '';
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/embed/')) {
      id = parsed.pathname.split('/')[2] ?? '';
    }
    if (!YOUTUBE_ID_RE.test(id)) return null;
    return {
      provider: 'youtube',
      id,
      watchUrl: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`,
      posterUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      ...(scale ? { scale } : {}),
    };
  }

  return null;
}

/** 提取正文引用的所有本机静态媒体相对路径（`public/uploads/media/<file>`），供原子发布与构建零死链校验复用。 */
export function extractLocalMediaFiles(markdown: string): string[] {
  const found = new Set<string>();
  const re = /\/uploads\/media\/([a-f0-9]{16,64}\.(?:webp|png|jpg|jpeg|gif|avif))/gi;
  for (const match of markdown.matchAll(re)) {
    const name = match[1]?.toLowerCase();
    if (name && LOCAL_MEDIA_FILENAME_RE.test(name)) {
      found.add(name);
    }
  }
  return [...found].sort();
}

/** 从 Markdown 正文提取首张可用展示图（支持普通图片，也支持视频的 `#poster=...` 封面帧）。 */
export function extractFirstMediaPreview(markdown: string): string {
  const re = /!\[[^\]]*\]\(([^\s)]+)(?:\s+['"][^)]*['"])?\)/g;
  for (const match of markdown.matchAll(re)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const parsed = parseMediaUrl(raw);
    if (parsed.kind === 'image' && isSafeMediaUrl(parsed.cleanUrl)) {
      return parsed.cleanUrl;
    }
    if (parsed.kind === 'video' && parsed.poster && isSafeMediaUrl(parsed.poster)) {
      return parsed.poster;
    }
  }
  return '';
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function unescapeAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function readAttr(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return match ? unescapeAttr(match[1] ?? '') : '';
}

function renderEnhancedFigure(
  imgTag: string,
  options: { isFirstImage: boolean; locale?: 'zh-CN' | 'en' },
): { html: string; consumedFirstImage: boolean } {
  const rawSrc = readAttr(imgTag, 'src');
  const alt = readAttr(imgTag, 'alt').trim();
  const title = readAttr(imgTag, 'title').trim();
  if (!rawSrc || !isSafeMediaUrl(rawSrc)) {
    return { html: imgTag, consumedFirstImage: false };
  }
  const parsed = parseMediaUrl(rawSrc);
  const orient = mediaOrientation(parsed.width, parsed.height);
  const orientAttr = orient ? ` data-orientation="${orient}"` : '';
  const scaleAttrs = parsed.scale ? ` data-scaled="true" style="--media-scale:${parsed.scale}%"` : '';
  const ratioStyle =
    parsed.width && parsed.height ? ` style="--media-ratio:${parsed.width}/${parsed.height}"` : '';
  const captionText = title || alt;
  const captionHtml = captionText ? `<figcaption class="media-caption">${escapeAttr(captionText)}</figcaption>` : '';

  if (parsed.kind === 'video') {
    const dimAttrs =
      parsed.width && parsed.height ? ` width="${parsed.width}" height="${parsed.height}"` : '';
    const posterAttr = parsed.poster ? ` poster="${escapeAttr(parsed.poster)}"` : '';
    const durationHtml =
      parsed.duration
        ? `<span class="media-duration tabular-nums" aria-hidden="true">${escapeAttr(formatMediaDuration(parsed.duration))}</span>`
        : '';
    const playLabel = options.locale === 'en' ? 'Play video' : '播放视频';
    const ariaLabel = captionText ? `${playLabel}：${captionText}` : playLabel;
    const html = `<figure class="media-figure media-video"${orientAttr}${scaleAttrs}><div class="media-video-frame"${ratioStyle}><video controls playsinline preload="metadata" loading="lazy"${dimAttrs}${posterAttr} src="${escapeAttr(parsed.cleanUrl)}" aria-label="${escapeAttr(ariaLabel)}"></video>${durationHtml}</div>${captionHtml}</figure>`;
    return { html, consumedFirstImage: false };
  }

  const dimAttrs =
    parsed.width && parsed.height ? ` width="${parsed.width}" height="${parsed.height}"` : '';
  const priorityAttrs = options.isFirstImage
    ? ' fetchpriority="high" decoding="async"'
    : ' loading="lazy" decoding="async"';
  const zoomHint = options.locale === 'en' ? 'Click to enlarge' : '点击放大';
  const html = `<figure class="media-figure media-image"${orientAttr}${scaleAttrs}><img src="${escapeAttr(parsed.cleanUrl)}" alt="${escapeAttr(alt)}"${dimAttrs}${priorityAttrs} tabindex="0" role="button" aria-haspopup="dialog" data-lightbox-src="${escapeAttr(parsed.cleanUrl)}" data-lightbox-caption="${escapeAttr(captionText)}" title="${escapeAttr(captionText || zoomHint)}" />${captionHtml}</figure>`;
  return { html, consumedFirstImage: true };
}

function renderExternalVideoFacade(embed: ExternalVideoEmbed, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const providerName = embed.provider === 'bilibili' ? 'Bilibili' : 'YouTube';
  const actionLabel = locale === 'en' ? `Play ${providerName} video` : `播放 ${providerName} 视频`;
  const openExternal = locale === 'en' ? `Open on ${providerName}` : `去 ${providerName} 打开`;
  const scaleAttrs = embed.scale ? ` data-scaled="true" style="--media-scale:${embed.scale}%"` : '';
  const posterImg = embed.posterUrl
    ? `<img class="media-embed-poster" src="${escapeAttr(embed.posterUrl)}" alt="${escapeAttr(actionLabel)}" loading="lazy" decoding="async" width="1280" height="720" />`
    : '';
  return `<figure class="media-figure media-embed"${scaleAttrs} data-media-embed="${embed.provider}" data-embed-url="${escapeAttr(embed.embedUrl)}" data-watch-url="${escapeAttr(embed.watchUrl)}"><div class="media-embed-shell">${posterImg}<button type="button" class="media-embed-trigger" aria-label="${escapeAttr(actionLabel)}"><span class="media-play-glyph" aria-hidden="true"></span><span class="media-embed-label">${escapeAttr(actionLabel)}</span></button></div><figcaption class="media-caption"><a href="${escapeAttr(embed.watchUrl)}" target="_blank" rel="noopener noreferrer">${escapeAttr(openExternal)} ↗</a></figcaption></figure>`;
}

const STANDALONE_LINK_INNER_RE = /^\s*<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>\s*$/i;
const IMAGE_PAIR_INNER_RE = /^\s*(<img\b[^>]*>)\s*(?:<br\s*\/?>\s*|\s*)(<img\b[^>]*>)\s*$/i;
const SINGLE_IMAGE_INNER_RE = /^\s*(<img\b[^>]*>)\s*$/i;
const PARAGRAPH_RE = /<p>([\s\S]*?)<\/p>/gi;

/**
 * 同构富媒体 HTML 增强（浏览器客户端与静态预渲染共用，单趟严格按文档顺序处理）：
 * 1) 独立行的 B站 / YouTube 链接 -> 点击加载 Facade（首屏零第三方脚本）；
 * 2) 连续两张图片 -> 自动并排对比组（零额外语法）；
 * 3) 单张图片 / 视频 -> 语义 <figure> + 精确宽高（CLS=0）+ 严格按文档顺序首图 fetchpriority="high"、后续图 loading="lazy"。
 */
export function enhanceArticleMediaHtml(
  sanitizedHtml: string,
  options: { locale?: 'zh-CN' | 'en' } = {},
): string {
  let seenFirstImage = false;
  const locale = options.locale ?? 'zh-CN';

  return sanitizedHtml.replace(PARAGRAPH_RE, (full, inner: string) => {
    const linkMatch = inner.match(STANDALONE_LINK_INNER_RE);
    if (linkMatch) {
      const href = unescapeAttr(linkMatch[1] ?? '').trim();
      const text = unescapeAttr(linkMatch[2] ?? '').trim();
      // 只有裸链或与链接本体等价的独立行才升级为视频卡片，避免误伤行内文字链接
      if (text === href || text.startsWith('http://') || text.startsWith('https://')) {
        const embed = parseExternalVideoUrl(href);
        if (embed) return renderExternalVideoFacade(embed, locale);
      }
      return full;
    }

    const pairMatch = inner.match(IMAGE_PAIR_INNER_RE);
    if (pairMatch) {
      const a = renderEnhancedFigure(pairMatch[1]!, { isFirstImage: !seenFirstImage, locale });
      if (a.consumedFirstImage) seenFirstImage = true;
      const b = renderEnhancedFigure(pairMatch[2]!, { isFirstImage: !seenFirstImage, locale });
      if (b.consumedFirstImage) seenFirstImage = true;
      return `<div class="media-pair">${a.html}${b.html}</div>`;
    }

    const singleMatch = inner.match(SINGLE_IMAGE_INNER_RE);
    if (singleMatch) {
      const enhanced = renderEnhancedFigure(singleMatch[1]!, { isFirstImage: !seenFirstImage, locale });
      if (enhanced.consumedFirstImage) seenFirstImage = true;
      return enhanced.html;
    }

    return full;
  });
}

export interface SniffedMediaType {
  mime: string;
  ext: string;
  kind: MediaKind;
}

function bytesMatch(buf: Uint8Array, offset: number, sig: readonly number[]): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(buf: Uint8Array, offset: number, len: number): string {
  if (buf.length < offset + len) return '';
  let s = '';
  for (let i = 0; i < len; i += 1) s += String.fromCharCode(buf[offset + i]!);
  return s;
}

/** 二进制文件头魔数嗅探（Fail-Closed：绝不信任后缀与 Content-Type，明确拒绝 SVG/HTML/脚本）。 */
export function sniffMediaMagicBytes(bytes: Uint8Array): SniffedMediaType | null {
  if (bytes.length < 12) return null;
  // 先拦截文本型伪装（SVG / HTML / XML）
  const headSample = asciiAt(bytes, 0, Math.min(64, bytes.length)).trimStart().toLowerCase();
  if (
    headSample.startsWith('<svg') ||
    headSample.startsWith('<!doctype') ||
    headSample.startsWith('<html') ||
    headSample.startsWith('<?xml') ||
    headSample.startsWith('<script')
  ) {
    return null;
  }

  // PNG
  if (bytesMatch(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: 'image/png', ext: '.png', kind: 'image' };
  }
  // JPEG
  if (bytesMatch(bytes, 0, [0xff, 0xd8, 0xff])) {
    return { mime: 'image/jpeg', ext: '.jpg', kind: 'image' };
  }
  // WebP: RIFF....WEBP
  if (asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp', kind: 'image' };
  }
  // GIF87a / GIF89a
  const gif = asciiAt(bytes, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') {
    return { mime: 'image/gif', ext: '.gif', kind: 'image' };
  }
  // WebM / EBML
  if (bytesMatch(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { mime: 'video/webm', ext: '.webm', kind: 'video' };
  }
  // ISO-BMFF (AVIF / MP4 / MOV)
  if (asciiAt(bytes, 4, 4) === 'ftyp') {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === 'avif' || brand === 'avis') {
      return { mime: 'image/avif', ext: '.avif', kind: 'image' };
    }
    if (brand === 'qt  ') {
      return { mime: 'video/quicktime', ext: '.mov', kind: 'video' };
    }
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'f4v '].includes(brand)) {
      return { mime: 'video/mp4', ext: '.mp4', kind: 'video' };
    }
  }
  return null;
}

export interface Mp4FaststartReport {
  isIsoBmff: boolean;
  brand: string;
  isQuickTime: boolean;
  hasMoov: boolean;
  hasMdat: boolean;
  /** true 表示 moov 元数据在 mdat 之前，支持浏览器边下边播与秒拖进度条 */
  faststart: boolean;
}

/**
 * 纯字节 ISO-BMFF 顶层 box 扫描：判断 MP4/MOV 的 `moov` 索引是否在 `mdat` 媒体数据之前。
 * 若文件大于 4MB，也支持只传入头部切片（若在头部直接看到 `moov` 且在 `mdat` 之前即可立即确证 faststart）。
 */
export function inspectMp4Faststart(bytes: Uint8Array): Mp4FaststartReport {
  const empty: Mp4FaststartReport = {
    isIsoBmff: false,
    brand: '',
    isQuickTime: false,
    hasMoov: false,
    hasMdat: false,
    faststart: false,
  };
  if (bytes.length < 12 || asciiAt(bytes, 4, 4) !== 'ftyp') return empty;

  const brand = asciiAt(bytes, 8, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let moovOffset = -1;
  let mdatOffset = -1;

  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset, false);
    const boxType = asciiAt(bytes, offset + 4, 4);
    if (size === 1) {
      if (offset + 16 > bytes.length) break;
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      size = hi * 4294967296 + lo;
      if (size < 16) break;
    } else if (size === 0) {
      size = bytes.length - offset;
    } else if (size < 8) {
      break;
    }

    if (boxType === 'moov' && moovOffset < 0) moovOffset = offset;
    if (boxType === 'mdat' && mdatOffset < 0) mdatOffset = offset;
    if (moovOffset >= 0 && mdatOffset >= 0) break;

    const next = offset + size;
    if (!Number.isFinite(next) || next <= offset) break;
    offset = next;
  }

  return {
    isIsoBmff: true,
    brand,
    isQuickTime: brand === 'qt  ',
    hasMoov: moovOffset >= 0,
    hasMdat: mdatOffset >= 0,
    faststart: moovOffset >= 0 && (mdatOffset < 0 || moovOffset < mdatOffset),
  };
}
