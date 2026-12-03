/**
 * 系列契约、排序归一化、连续性审计与合集 Markdown 渲染（唯一共享真源）。
 */
import { stripFrontmatterBlock } from './article-version.js';
import type { ContentBundleSha256 } from './content-bundle.js';

export const SERIES_MARKDOWN_FORMAT = 'walker-series-markdown/v1' as const;

export type SeriesMutationOp =
  | { action: 'reorder'; series: string; orderedSlugs: string[] }
  | { action: 'rename'; from: string; to: string }
  | { action: 'dissolve'; series: string };

export interface SeriesMutationResult {
  ok: boolean;
  action: SeriesMutationOp['action'];
  series: string;
  affectedSlugs: string[];
  commit?: string | null;
  publishedRemote: boolean;
  message: string;
}

export interface SeriesMarkdownExport {
  format: typeof SERIES_MARKDOWN_FORMAT;
  series: string;
  count: number;
  exportedAt: string;
  sha256: string;
  filename: string;
  markdown: string;
  slugs: string[];
}

export interface SeriesContinuityIssue {
  series: string;
  reason: string;
  slugs: string[];
}

export function parseSeriesOrder(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function numericSeriesOrder(value?: number | null): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
}

/** 按 `seriesOrder` 升序、`date` 升序、`slug` 升序排列系列成员（不修改原数组）。 */
export function sortSeriesMembers<
  T extends { slug: string; date?: string; seriesOrder?: number | null },
>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const orderCmp = numericSeriesOrder(a.seriesOrder) - numericSeriesOrder(b.seriesOrder);
    if (orderCmp !== 0) return orderCmp;
    const dateCmp = (a.date ?? '').localeCompare(b.date ?? '');
    if (dateCmp !== 0) return dateCmp;
    return a.slug.localeCompare(b.slug);
  });
}

/** 生成从 1 开始的连续 `1..N` 序号规划。 */
export function planSeriesOrderNormalization<
  T extends { slug: string; date?: string; seriesOrder?: number | null },
>(members: readonly T[]): Array<{ slug: string; order: number }> {
  return sortSeriesMembers(members).map((member, idx) => ({
    slug: member.slug,
    order: idx + 1,
  }));
}

/** 按去除首尾空白的非空 `series` 分组，审计每组是否满足整数 `>= 1`、无重复、连续 `1..N`。 */
export function auditSeriesContinuity(
  items: ReadonlyArray<{ slug: string; series?: string; seriesOrder?: number | null }>,
): SeriesContinuityIssue[] {
  const groups = new Map<string, Array<{ slug: string; seriesOrder?: number | null }>>();
  for (const item of items) {
    const name = typeof item.series === 'string' ? item.series.trim() : '';
    if (!name) continue;
    const list = groups.get(name);
    if (list) {
      list.push(item);
    } else {
      groups.set(name, [item]);
    }
  }

  const issues: SeriesContinuityIssue[] = [];
  for (const [series, members] of groups) {
    const reasons: string[] = [];
    const offending = new Set<string>();
    const byOrder = new Map<number, string[]>();

    for (const member of members) {
      const order = member.seriesOrder;
      if (typeof order !== 'number' || !Number.isInteger(order) || order < 1) {
        offending.add(member.slug);
        continue;
      }
      const bucket = byOrder.get(order);
      if (bucket) {
        bucket.push(member.slug);
      } else {
        byOrder.set(order, [member.slug]);
      }
    }

    if (offending.size > 0) {
      reasons.push('存在缺失或非正整数的 seriesOrder（需为 >= 1 的整数）');
    }

    const dupSlugs: string[] = [];
    for (const slugs of byOrder.values()) {
      if (slugs.length > 1) {
        dupSlugs.push(...slugs);
      }
    }
    if (dupSlugs.length > 0) {
      reasons.push('存在重复的 seriesOrder');
      for (const slug of dupSlugs) offending.add(slug);
    }

    if (reasons.length === 0) {
      const sorted = sortSeriesMembers(members);
      const isContiguous = sorted.every((member, idx) => member.seriesOrder === idx + 1);
      if (!isContiguous) {
        reasons.push(`seriesOrder 未连续编号为 1..${members.length}`);
        for (const member of sorted) offending.add(member.slug);
      }
    }

    if (reasons.length > 0) {
      issues.push({
        series,
        reason: reasons.join('；'),
        slugs: [...offending],
      });
    }
  }

  return issues;
}

function sanitizeSeriesFilename(series: string): string {
  const cleaned = series
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-')
    .replace(/\.+/g, (dots) => (dots.length > 1 ? '-' : '.'))
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return `${cleaned || 'series'}.md`;
}

/** 按系列顺序拼接合集 Markdown（剥除每篇 frontmatter）并计算 sha256 与安全文件名。 */
export function renderSeriesAnthologyMarkdown(
  series: string,
  docs: ReadonlyArray<{
    slug: string;
    title: string;
    date?: string;
    seriesOrder?: number | null;
    raw: string;
  }>,
  sha: ContentBundleSha256,
  exportedAt = new Date().toISOString(),
): SeriesMarkdownExport {
  const sorted = sortSeriesMembers(docs);
  const header = `# ${series}\n\n> 共 ${sorted.length} 篇`;
  const sections = sorted.map((doc, idx) => {
    const body = stripFrontmatterBlock(doc.raw).trim();
    return `## ${idx + 1}. ${doc.title}\n\n${body}`;
  });
  const markdown =
    sections.length > 0 ? `${header}\n\n${sections.join('\n\n---\n\n')}\n` : `${header}\n`;

  return {
    format: SERIES_MARKDOWN_FORMAT,
    series,
    count: sorted.length,
    exportedAt,
    sha256: sha(markdown),
    filename: sanitizeSeriesFilename(series),
    markdown,
    slugs: sorted.map((doc) => doc.slug),
  };
}
