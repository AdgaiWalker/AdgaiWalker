import { wikiLinkPattern } from './content.js';
import { GRAPH_DEFAULT_BROWSE_PATH } from './graph-types.js';

/** 判断链接是否带 URI 协议（http:/https:/mailto:...）或协议相对 //host。 */
export function isExternalHref(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
}

/**
 * `slug#heading` / `slug^block` → `slug`。
 * PRD 偏离 D3：现有解析器不支持锚点，锚点级链接按整篇建边。
 */
export function stripLinkAnchor(raw: string): string {
  const trimmed = raw.trim();
  const cut = trimmed.search(/[#^]/);
  return cut === -1 ? trimmed : trimmed.slice(0, cut).trim();
}

export function basenameOfPath(target: string): string {
  const parts = target.split('/');
  return parts[parts.length - 1] ?? target;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 把站内 markdown 链接的 href 解析为库内笔记 slug；不是库内笔记则返回 null。
 * 与 Obsidian 一致：外链、锚点、站内路由（如 /tools/resources）都不是边。
 */
export function resolveVaultHref(
  href: string,
  browsePath: string = GRAPH_DEFAULT_BROWSE_PATH,
): string | null {
  const clean = href.split('#')[0]!.split('?')[0]!.trim();
  if (!clean || isExternalHref(clean)) return null;
  const base = browsePath.replace(/\/$/, '');
  if (base && clean.startsWith(`${base}/`)) {
    const slug = safeDecodeURIComponent(clean.slice(base.length + 1)).replace(/\/+$/, '');
    return slug || null;
  }
  if (/\.(md|mdx)$/i.test(clean) && !clean.includes('/')) {
    return clean.replace(/\.(md|mdx)$/i, '');
  }
  return null;
}

export type ExtractedLinks = {
  /** 指向笔记 slug 的目标（wiki 链接 + 库内 markdown 链接） */
  notes: string[];
  /** 指向附件路径的引用（命中附件集合的 wiki 链接 / 内嵌 / markdown 图片链接） */
  attachments: string[];
};

export type ExtractLinkOptions = {
  browsePath?: string;
  /** 附件集合：完整路径与文件名都可命中 */
  attachments?: ReadonlyMap<string, string>;
};

/**
 * 抽取一条正文里的全部库内链接目标（PRD §2.1 的边来源）。
 * 外链、站内路由、纯锚点一律不产出目标。
 */
export function extractBodyLinks(
  body: string,
  options: ExtractLinkOptions = {},
): ExtractedLinks {
  const browsePath = options.browsePath ?? GRAPH_DEFAULT_BROWSE_PATH;
  const attachments = options.attachments;
  const notes: string[] = [];
  const attachmentRefs: string[] = [];

  const matchAttachment = (candidate: string): string | null =>
    attachments?.get(candidate) ?? attachments?.get(basenameOfPath(candidate)) ?? null;

  // 1) wiki 链接：[[slug]] / [[slug|label]] / ![[slug]]
  for (const match of body.matchAll(wikiLinkPattern())) {
    const target = stripLinkAnchor(match[1] ?? '');
    if (!target) continue;
    const attachment = matchAttachment(target);
    if (attachment) {
      attachmentRefs.push(attachment);
      continue;
    }
    notes.push(target);
  }

  // 2) markdown 链接 / 图片嵌入：[text](target) / ![alt](target)
  for (const match of body.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = (match[1] ?? '').trim();
    if (!href || href.startsWith('#')) continue;
    const slug = resolveVaultHref(href, browsePath);
    if (slug) {
      notes.push(slug);
      continue;
    }
    if (isExternalHref(href)) continue;
    const attachment = matchAttachment(safeDecodeURIComponent(href));
    if (attachment) attachmentRefs.push(attachment);
  }

  return { notes, attachments: attachmentRefs };
}
