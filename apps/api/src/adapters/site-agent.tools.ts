/**
 * Walker 站内 Agent 只读工具集（供 Gemini Interactions API Function Calling 调用）。
 *
 * 宪政红线（fail-closed）：
 * - get_profile：读 @walker/shared/assistant 的 SITE_OWNER_PROFILE（dsh-mail 无链接、代词「他」）
 * - search_site / read_article：只读 FsSiteContentIndex.loadCitableFull()（公开+可读+可引用+非 deny）
 * - get_graph_neighbors：只读 FsPublicSnapshotRepository.readActive() + readDeniedSlugs()，
 *   边严格由 @walker/shared/graph 的 extractBodyLinks 从正文抽取（绝不读 frontmatter.related/series），
 *   不可读或 deny 的节点一律剔除，非 citable 邻居省略 summary。
 */
import { SITE_OWNER_PROFILE } from '@walker/shared/assistant';
import { extractBodyLinks } from '@walker/shared/graph';
import { isPublicSlugDenied, type PublicDenyState } from '@walker/shared/ops';
import type { FsPublicSnapshotRepository } from './fs-public-snapshot.repository';
import type { SiteContentFullEntry } from './fs-site-content-index';

export interface SiteAgentToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const SITE_AGENT_TOOL_DECLARATIONS: readonly SiteAgentToolDeclaration[] = [
  {
    type: 'function',
    name: 'get_profile',
    description: '获取站主 Dora 的公开资料：性别与代词（他/男）、学校背景、时间线、作品项目与公开联系方式。',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'search_site',
    description: '按关键词搜索站内已公开且可引用的文章，返回匹配的 slug、标题、摘要、标签与相关片段。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词或短语，例如「便携屏」「MacBook」「低成本」' },
        limit: { type: 'integer', description: '最多返回条数（1-8，默认 5）' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'read_article',
    description: '根据 slug 精读一篇站内可引用文章的正文内容，用于核验型号、价格、步骤与原话。',
    parameters: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '文章 slug（来自目录概览或 search_site 返回）' },
      },
      required: ['slug'],
    },
  },
  {
    type: 'function',
    name: 'get_graph_neighbors',
    description: '查询某篇公开文章在正文双向链接知识图谱中的出链与入链邻居。',
    parameters: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '文章 slug' },
      },
      required: ['slug'],
    },
  },
] as const;

const MAX_ARTICLE_BODY_CHARS = 8_000;
const EMPTY_DENY: PublicDenyState = new Set<string>();
const MS_PER_DAY = 86_400_000;

function parseUpdatedMs(updated?: string): number | null {
  if (!updated) return null;
  const trimmed = updated.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function tokenizeQuery(query: string): string[] {
  const cleaned = query.trim().toLowerCase();
  if (!cleaned) return [];
  const raw = cleaned.split(/[\s,，。、；;!?！？/]+/).filter(Boolean);
  const terms = new Set<string>();
  for (const token of raw) {
    terms.add(token);
    // 对长中文连续词切出 2 字滑窗提升召回
    if (/[\u4e00-\u9fa5]{3,}/.test(token)) {
      for (let i = 0; i <= token.length - 2; i += 1) {
        terms.add(token.slice(i, i + 2));
      }
    }
  }
  return [...terms].slice(0, 24);
}

function buildSnippet(body: string, terms: readonly string[]): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const lower = flat.toLowerCase();
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1) {
      const start = Math.max(0, idx - 60);
      const end = Math.min(flat.length, idx + 140);
      return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
    }
  }
  return flat.slice(0, 160) + (flat.length > 160 ? '…' : '');
}

export function toolStatusLabel(
  name: string,
  args: Record<string, unknown>,
  citableTitles?: ReadonlyMap<string, string>,
): string {
  switch (name) {
    case 'get_profile':
      return '正在翻看站主资料…';
    case 'search_site': {
      const q = typeof args.query === 'string' ? args.query.trim().slice(0, 18) : '';
      return q ? `正在检索站内笔记「${q}」…` : '正在检索站内笔记…';
    }
    case 'read_article': {
      const slug = typeof args.slug === 'string' ? args.slug.trim() : '';
      const title = citableTitles?.get(slug);
      return title ? `正在精读《${title}》…` : '正在精读站内文章…';
    }
    case 'get_graph_neighbors': {
      const slug = typeof args.slug === 'string' ? args.slug.trim() : '';
      const title = citableTitles?.get(slug);
      return title ? `正在查看《${title}》的关联文章…` : '正在查看知识图谱关联…';
    }
    default:
      return '正在查证站内资料…';
  }
}

export interface SiteAgentToolContext {
  entries: readonly SiteContentFullEntry[];
  citableTitles: ReadonlyMap<string, string>;
  snapshotRepo?: FsPublicSnapshotRepository | null;
}

export function createSiteAgentToolExecutor(ctx: SiteAgentToolContext) {
  const entryBySlug = new Map(ctx.entries.map((entry) => [entry.slug, entry]));

  return async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ result: unknown; isError?: boolean }> => {
    switch (name) {
      case 'get_profile':
        return { result: SITE_OWNER_PROFILE };

      case 'search_site': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) return { result: { hits: [], total: 0 } };
        const rawLimit = Number(args.limit);
        const limit = Number.isFinite(rawLimit)
          ? Math.max(1, Math.min(8, Math.trunc(rawLimit)))
          : 5;
        const terms = tokenizeQuery(query);
        let newestMs: number | null = null;
        for (const entry of ctx.entries) {
          const ms = parseUpdatedMs(entry.updated);
          if (ms !== null && (newestMs === null || ms > newestMs)) {
            newestMs = ms;
          }
        }
        const scored = ctx.entries
          .map((entry) => {
            const titleLower = entry.title.toLowerCase();
            const summaryLower = entry.summary.toLowerCase();
            const tagsLower = entry.tags.join(' ').toLowerCase();
            const bodyLower = entry.body.toLowerCase();
            let score = 0;
            for (const term of terms) {
              if (titleLower.includes(term)) score += 6;
              if (tagsLower.includes(term)) score += 4;
              if (summaryLower.includes(term)) score += 3;
              if (bodyLower.includes(term)) score += 1;
            }
            const entryMs = parseUpdatedMs(entry.updated);
            const recencyBonus =
              newestMs !== null && entryMs !== null
                ? Math.max(0, 2 - Math.max(0, (newestMs - entryMs) / MS_PER_DAY) / 120)
                : 0;
            return { entry, score, recencyBonus };
          })
          .filter((item) => item.score > 0)
          .sort((a, b) => {
            const diff = b.score + b.recencyBonus - (a.score + a.recencyBonus);
            if (diff !== 0) return diff;
            return (b.entry.updated ?? '').localeCompare(a.entry.updated ?? '');
          })
          .slice(0, limit);

        return {
          result: {
            query,
            total: scored.length,
            hits: scored.map(({ entry }) => ({
              slug: entry.slug,
              title: entry.title,
              updated: entry.updated ?? '',
              summary: entry.summary,
              tags: entry.tags,
              snippet: buildSnippet(entry.body, terms),
            })),
          },
        };
      }

      case 'read_article': {
        const slug = typeof args.slug === 'string' ? args.slug.trim() : '';
        const entry = slug ? entryBySlug.get(slug) : undefined;
        if (!entry) {
          return {
            result: { error: 'not-found-or-not-citable', slug },
            isError: true,
          };
        }
        const truncated = entry.body.length > MAX_ARTICLE_BODY_CHARS;
        return {
          result: {
            slug: entry.slug,
            title: entry.title,
            updated: entry.updated ?? '',
            summary: entry.summary,
            tags: entry.tags,
            truncated,
            body: truncated ? `${entry.body.slice(0, MAX_ARTICLE_BODY_CHARS)}\n\n（后文已截断）` : entry.body,
          },
        };
      }

      case 'get_graph_neighbors': {
        const slug = typeof args.slug === 'string' ? args.slug.trim() : '';
        if (!slug) {
          return { result: { error: 'missing-slug' }, isError: true };
        }
        if (!ctx.snapshotRepo) {
          return { result: { error: 'graph-unavailable', slug }, isError: true };
        }
        try {
          const snapshot = await ctx.snapshotRepo.readActive();
          const denied: PublicDenyState =
            (await ctx.snapshotRepo.readDeniedSlugs?.()) ?? EMPTY_DENY;
          const visible = snapshot.items.filter(
            (item) => item.readable === true && !isPublicSlugDenied(denied, item.slug),
          );
          const bySlug = new Map(visible.map((item) => [item.slug, item]));
          const source = bySlug.get(slug);
          if (!source) {
            return { result: { error: 'not-found-or-denied', slug }, isError: true };
          }

          const toNeighbor = (item: (typeof visible)[number]) =>
            item.citable === true
              ? { slug: item.slug, title: item.title, summary: item.summary, citable: true }
              : { slug: item.slug, title: item.title, citable: false };

          // 边严格来自正文内部链接（extractBodyLinks），绝不读 frontmatter.related / series
          const outSlugs = [...new Set(extractBodyLinks(source.body).notes)].filter(
            (target) => target !== slug && bySlug.has(target),
          );
          const outgoing = outSlugs.map((target) => toNeighbor(bySlug.get(target)!));

          const incoming: Array<ReturnType<typeof toNeighbor>> = [];
          for (const candidate of visible) {
            if (candidate.slug === slug) continue;
            const links = extractBodyLinks(candidate.body).notes;
            if (links.includes(slug)) {
              incoming.push(toNeighbor(candidate));
            }
          }

          return {
            result: {
              slug: source.slug,
              title: source.title,
              outgoing: outgoing.slice(0, 12),
              incoming: incoming.slice(0, 12),
            },
          };
        } catch {
          return { result: { error: 'graph-unavailable', slug }, isError: true };
        }
      }

      default:
        return { result: { error: 'unknown-tool', name }, isError: true };
    }
  };
}
