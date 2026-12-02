/**
 * 社交媒体分享与摘要提取（单一真相源 SSOT）。
 */
import { stripFrontmatterBlock } from './article-version.js';
import { normalizeLf } from './content.js';
import { SITE_ORIGIN } from './site-identity.js';

export type SocialShareAngle = 'overview' | 'quote' | 'practical';

export interface SocialShareRecord {
  id: string;
  slug: string;
  channel: string;
  angle?: string | null;
  note?: string | null;
  createdAt: string;
}

export interface ContentSocialStats {
  slug: string;
  shareCount: number;
  lastSharedAt: string | null;
  records: SocialShareRecord[];
}

export type AllContentSocialStats = Record<string, { shareCount: number; lastSharedAt: string | null }>;

export interface SocialSharePayload {
  title: string;
  slug: string;
  summary?: string | null;
  tags?: string[];
  siteBaseUrl?: string;
  angle?: SocialShareAngle;
  customText?: string;
}

export const DEFAULT_SITE_BASE_URL = SITE_ORIGIN;
export const DEFAULT_SHARE_TAGS = ['Walker', 'AI'];

export function getPublicPostUrl(slug: string, siteBaseUrl = DEFAULT_SITE_BASE_URL): string {
  return `${siteBaseUrl.trim().replace(/\/+$/, '')}/posts/${encodeURIComponent(slug.trim())}`;
}

export function extractSummaryFromRaw(raw?: string | null): string {
  if (!raw) return '';
  const normalized = normalizeLf(raw);
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---/);
  if (fmMatch) {
    const lines = fmMatch[1].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(?:summary|description):[ \t]*(.*)$/);
      if (!m) continue;
      const head = m[1].trim();
      if (/^[>|][+-]?\d*$/.test(head) || !head) {
        const parts: string[] = [];
        for (let j = i + 1; j < lines.length && (/^[ \t]+/.test(lines[j]) || lines[j].trim() === ''); j++) {
          if (lines[j].trim()) parts.push(lines[j].trim());
        }
        if (parts.length > 0) return parts.join(' ');
      } else {
        const cleaned = head.replace(/^['"]|['"]$/g, '').trim();
        if (cleaned) return cleaned;
      }
    }
  }
  const body = stripFrontmatterBlock(normalized).trim();
  for (const p of body.split(/\n\s*\n/)) {
    const line = p.trim();
    if (line && !line.startsWith('#') && !line.startsWith('![')) return line.slice(0, 140);
  }
  return '';
}

function cleanSummary(summary?: string | null, maxLen = 100): string {
  if (!summary) return '';
  const cleaned = summary.replace(/[#*`_~>[\]]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

function formatShareText(payload: SocialSharePayload, angle: SocialShareAngle, includeUrl: boolean): string {
  const title = payload.title.trim();
  const summary = cleanSummary(payload.summary, includeUrl && angle === 'overview' ? 140 : 90);
  const tags = (payload.tags?.length ? payload.tags : DEFAULT_SHARE_TAGS)
    .map((tag) => `#${tag.replace(/^[#\s]+/, '')}`)
    .join(' ');

  const lines: string[] =
    angle === 'quote'
      ? [summary ? `“${summary}”` : `“${title}”`, `—— 摘自《${title}》`]
      : angle === 'practical'
        ? ['💡 实战技巧与要点速查：', `【${title}】`, ...(summary ? [summary] : [])]
        : includeUrl
          ? [`【${title}】`, ...(summary ? [summary] : [])]
          : [summary ? `【${title}】\n${summary}` : `【${title}】`];

  if (includeUrl) {
    lines.push('', `🔗 阅读全文：${getPublicPostUrl(payload.slug, payload.siteBaseUrl)}`);
  } else if (tags) {
    lines.push('');
  }
  if (tags) lines.push(tags);
  return lines.join('\n');
}

export function buildXShareText(payload: SocialSharePayload): string {
  return formatShareText(payload, 'overview', false);
}

export function buildAngleShareText(payload: SocialSharePayload, angle: SocialShareAngle = 'overview'): string {
  return formatShareText(payload, angle, false);
}

export function buildXShareIntentUrl(payload: SocialSharePayload): string {
  const text = payload.customText?.trim() || formatShareText(payload, payload.angle || 'overview', false);
  const url = getPublicPostUrl(payload.slug, payload.siteBaseUrl);
  return `https://x.com/intent/tweet?${new URLSearchParams({ text, url }).toString()}`;
}

export function buildSocialCopyText(payload: SocialSharePayload): string {
  return formatShareText(payload, payload.angle || 'overview', true);
}
