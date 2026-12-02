import {
  HttpStatus } from '@nestjs/common';
import matter from 'gray-matter';
import {
  isValidContentSlug,
  normalizeLf,
  planSeriesOrderNormalization,
  sortSeriesMembers,
  type SeriesMutationOp,
  } from '@walker/shared';
import { ApiError,
  validationError } from '../common/http-error';
import type { ContentFileDetail,
} from '../adapters/fs-content-file.repository';

export interface SeriesDocMeta {
  slug: string;
  ext: '.md' | '.mdx';
  raw: string;
  hash: string;
  updatedAt: string;
  title: string;
  date: string;
  series: string;
  seriesOrder: number | null;
}

export interface SeriesFileUpdate {
  slug: string;
  ext: '.md' | '.mdx';
  currentHash: string;
  nextRaw: string;
}

export function extractSeriesDocMeta(doc: ContentFileDetail): SeriesDocMeta {
  let data: Record<string, unknown> = {};
  try {
    data = (matter(doc.raw).data ?? {}) as Record<string, unknown>;
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : (doc.title || doc.slug);
  const date =
    data.date instanceof Date
      ? data.date.toISOString().slice(0, 10)
      : typeof data.date === 'string'
        ? data.date.trim()
        : '';
  const series = typeof data.series === 'string' ? data.series.trim() : '';
  const rawOrder = data.seriesOrder;
  const seriesOrder =
    typeof rawOrder === 'number' && Number.isFinite(rawOrder)
      ? rawOrder
      : typeof rawOrder === 'string' && rawOrder.trim() !== '' && Number.isFinite(Number(rawOrder))
        ? Number(rawOrder)
        : null;

  return {
    slug: doc.slug,
    ext: doc.ext,
    raw: doc.raw,
    hash: doc.hash,
    updatedAt: doc.updatedAt,
    title,
    date,
    series,
    seriesOrder,
  };
}

function formatYamlScalar(value: string): string {
  const trimmed = value.trim();
  const unsafe =
    trimmed !== value ||
    trimmed.length === 0 ||
    /[:#"'{\[\]&*?|<>=!%@`\\\n\r]/.test(value) ||
    /^[-?:,\[\]{}]/.test(value) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(value) ||
    /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(value);
  return unsafe ? JSON.stringify(value) : value;
}

/**
 * 仅增删改 YAML frontmatter 的 `series` / `seriesOrder` 字段：
 * 统一 LF，保留其余所有字段、YAML 注释与 Markdown 正文字节不变。
 */
export function patchSeriesFrontmatter(
  raw: string,
  patch: { series: string; seriesOrder: number } | { series: null; seriesOrder: null },
): string {
  const normalized = normalizeLf(raw);
  if (!normalized.startsWith('---\n')) {
    throw validationError('正文须以 YAML frontmatter --- 开头');
  }
  const lines = normalized.split('\n');
  const endIdx = lines.findIndex((line, idx) => idx > 0 && /^---\s*$/.test(line));
  if (endIdx === -1) {
    throw validationError('YAML frontmatter 缺少结束分隔符 ---');
  }
  const fmLines = lines.slice(1, endIdx);
  const restLines = lines.slice(endIdx);

  const nextFm: string[] = [];
  let replacedSeries = false;
  let replacedOrder = false;
  let seriesInsertIdx = -1;

  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i]!;
    const isSeries = /^series\s*:/.test(line);
    const isOrder = /^seriesOrder\s*:/.test(line);
    if (!isSeries && !isOrder) {
      nextFm.push(line);
      continue;
    }
    while (i + 1 < fmLines.length && /^[ \t]+\S/.test(fmLines[i + 1]!)) {
      i += 1;
    }
    if (isSeries && patch.series !== null && !replacedSeries) {
      nextFm.push(`series: ${formatYamlScalar(patch.series)}`);
      replacedSeries = true;
      seriesInsertIdx = nextFm.length;
    } else if (isOrder && patch.seriesOrder !== null && !replacedOrder) {
      nextFm.push(`seriesOrder: ${patch.seriesOrder}`);
      replacedOrder = true;
    }
  }

  if (patch.series !== null && !replacedSeries) {
    const orderIdx = nextFm.findIndex((line) => /^seriesOrder\s*:/.test(line));
    const line = `series: ${formatYamlScalar(patch.series)}`;
    if (orderIdx !== -1) {
      nextFm.splice(orderIdx, 0, line);
      seriesInsertIdx = orderIdx + 1;
    } else {
      let insertAt = nextFm.length;
      while (insertAt > 0 && nextFm[insertAt - 1] === '') insertAt -= 1;
      nextFm.splice(insertAt, 0, line);
      seriesInsertIdx = insertAt + 1;
    }
  }

  if (patch.seriesOrder !== null && !replacedOrder) {
    const line = `seriesOrder: ${patch.seriesOrder}`;
    if (seriesInsertIdx !== -1) {
      nextFm.splice(seriesInsertIdx, 0, line);
    } else {
      let insertAt = nextFm.length;
      while (insertAt > 0 && nextFm[insertAt - 1] === '') insertAt -= 1;
      nextFm.splice(insertAt, 0, line);
    }
  }

  return ['---', ...nextFm, ...restLines].join('\n');
}

export function parseSeriesMutationOp(rawBody: unknown): SeriesMutationOp {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw validationError('系列操作请求必须是 JSON 对象');
  }
  const body = rawBody as Record<string, unknown>;
  if (body.action === 'reorder') {
    const series = typeof body.series === 'string' ? body.series.trim() : '';
    if (!series) throw validationError('series 不能为空');
    if (!Array.isArray(body.orderedSlugs)) throw validationError('orderedSlugs 必须是数组');
    const seen = new Set<string>();
    const orderedSlugs: string[] = [];
    for (const item of body.orderedSlugs) {
      const slug = typeof item === 'string' ? item.trim() : '';
      if (!isValidContentSlug(slug)) {
        throw validationError(`orderedSlugs 包含无效 slug：${String(item)}`);
      }
      if (!seen.has(slug)) {
        seen.add(slug);
        orderedSlugs.push(slug);
      }
    }
    return { action: 'reorder', series, orderedSlugs };
  }
  if (body.action === 'rename') {
    const from = typeof body.from === 'string' ? body.from.trim() : '';
    const to = typeof body.to === 'string' ? body.to.trim() : '';
    if (!from || !to) throw validationError('from 与 to 系列名称均不能为空');
    return { action: 'rename', from, to };
  }
  if (body.action === 'dissolve') {
    const series = typeof body.series === 'string' ? body.series.trim() : '';
    if (!series) throw validationError('series 不能为空');
    return { action: 'dissolve', series };
  }
  throw validationError('不支持的系列操作 action（仅支持 reorder / rename / dissolve）');
}

export function planSeriesMutation(
  op: SeriesMutationOp,
  docs: readonly SeriesDocMeta[],
): { targetSeries: string; commitMessage: string; updates: SeriesFileUpdate[] } {
  const buildUpdates = (
    targets: ReadonlyArray<{ doc: SeriesDocMeta; patch: { series: string; seriesOrder: number } | { series: null; seriesOrder: null } }>,
  ): SeriesFileUpdate[] =>
    targets.flatMap(({ doc, patch }) => {
      const nextRaw = patchSeriesFrontmatter(doc.raw, patch);
      if (nextRaw === normalizeLf(doc.raw)) return [];
      return [{ slug: doc.slug, ext: doc.ext, currentHash: doc.hash, nextRaw }];
    });

  if (op.action === 'reorder') {
    const members = docs.filter((d) => d.series === op.series);
    if (members.length === 0) {
      throw new ApiError('series-not-found', HttpStatus.NOT_FOUND, `找不到系列「${op.series}」`);
    }
    const memberMap = new Map(members.map((m) => [m.slug, m]));
    const ordered = op.orderedSlugs.filter((slug) => memberMap.has(slug)).map((slug) => memberMap.get(slug)!);
    const orderedSet = new Set(ordered.map((m) => m.slug));
    const unlisted = sortSeriesMembers(members.filter((m) => !orderedSet.has(m.slug)));
    const finalList = [...ordered, ...unlisted];
    const updates = buildUpdates(
      finalList.map((doc, idx) => ({ doc, patch: { series: op.series, seriesOrder: idx + 1 } })),
    );
    return {
      targetSeries: op.series,
      commitMessage: `content: 重排系列「${op.series}」(${updates.length} 篇)`,
      updates,
    };
  }

  if (op.action === 'rename') {
    const fromMembers = docs.filter((d) => d.series === op.from);
    if (fromMembers.length === 0) {
      throw new ApiError('series-not-found', HttpStatus.NOT_FOUND, `找不到系列「${op.from}」`);
    }
    const toMembers = op.from === op.to ? [] : docs.filter((d) => d.series === op.to);
    const docMap = new Map(docs.map((d) => [d.slug, d]));
    const combinedSlugs = [
      ...planSeriesOrderNormalization(toMembers).map((p) => p.slug),
      ...planSeriesOrderNormalization(fromMembers).map((p) => p.slug),
    ];
    const updates = buildUpdates(
      combinedSlugs.map((slug, idx) => ({
        doc: docMap.get(slug)!,
        patch: { series: op.to, seriesOrder: idx + 1 },
      })),
    );
    return {
      targetSeries: op.to,
      commitMessage: `content: 重命名系列「${op.from}」为「${op.to}」(${updates.length} 篇)`,
      updates,
    };
  }

  const members = sortSeriesMembers(docs.filter((d) => d.series === op.series));
  if (members.length === 0) {
    throw new ApiError('series-not-found', HttpStatus.NOT_FOUND, `找不到系列「${op.series}」`);
  }
  const updates = buildUpdates(
    members.map((doc) => ({ doc, patch: { series: null, seriesOrder: null } })),
  );
  return {
    targetSeries: op.series,
    commitMessage: `content: 解散系列「${op.series}」(${updates.length} 篇)`,
    updates,
  };
}
