/**
 * 文章时间轴与里程碑修订解析（唯一真相源）。
 *
 * 规则：
 * - 只有 v2+ 里程碑版本才计为实质修订（v1 仅代表首次入库/补票，不扭曲时间轴）。
 * - 有效日期取 `date` 与 `revisedAt` 中较晚的 YYYY-MM-DD。
 * - 同日排序：有同日修订时间戳的优先于当日默认零点；同系列按 `seriesOrder` 升序，否则按中文标题与 slug 确定性回退。
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface PostChronoItem {
  slug: string;
  title: string;
  date: string;
  revisedAt?: string;
  series?: string;
  seriesOrder?: number | null;
}

function extractValidDay(value?: string): string {
  if (typeof value !== 'string') return '';
  const day = value.slice(0, 10);
  return DAY_RE.test(day) ? day : '';
}

/** 仅 v2+ 里程碑版本视为实质修订，返回最新版本的发布时间，否则返回空串。 */
export function resolveMilestoneRevisedAt(
  versions: ReadonlyArray<{ publishedAt: string }>,
): string {
  return versions.length >= 2 ? (versions[versions.length - 1]?.publishedAt ?? '') : '';
}

/** 比较 `revisedAt` 与 `date` 的日期部分（YYYY-MM-DD），返回较晚的一天。 */
export function resolveEffectivePostDay(item: { date: string; revisedAt?: string }): string {
  const dateDay = extractValidDay(item.date);
  const revisedDay = extractValidDay(item.revisedAt);
  if (!revisedDay) return dateDay;
  if (!dateDay) return revisedDay;
  return revisedDay > dateDay ? revisedDay : dateDay;
}

/** 当且仅当 `revisedAt` 日期晚于 `date` 日期时为 true。 */
export function isSubstantiallyRevised(item: { date: string; revisedAt?: string }): boolean {
  const dateDay = extractValidDay(item.date);
  const revisedDay = extractValidDay(item.revisedAt);
  return Boolean(dateDay && revisedDay && revisedDay > dateDay);
}

function resolveSameDayIsoTimestamp(
  item: { revisedAt?: string },
  effectiveDay: string,
): string {
  if (typeof item.revisedAt === 'string' && item.revisedAt.slice(0, 10) === effectiveDay) {
    return item.revisedAt;
  }
  return `${effectiveDay}T00:00:00.000Z`;
}

function compareIsoTimestampDesc(tsA: string, tsB: string): number {
  const parsedA = Date.parse(tsA);
  const parsedB = Date.parse(tsB);
  const msA = Number.isFinite(parsedA) ? parsedA : Number.NEGATIVE_INFINITY;
  const msB = Number.isFinite(parsedB) ? parsedB : Number.NEGATIVE_INFINITY;
  if (msA !== msB) return msA > msB ? -1 : 1;
  if (tsA !== tsB) return tsA > tsB ? -1 : 1;
  return 0;
}

/**
 * 按活跃度严格全序比较文章（7 键标量元组，保证反自反、反对称、传递性与排列无关性）：
 * effectiveDay 降序 → sameDayIsoTimestamp 降序 → hasSeries 升序 → series 升序 →
 * seriesOrder 有限值升序（nullish 在后）→ title ('zh-CN') 升序 → slug 升序。
 */
export function comparePostsByActivityDesc(a: PostChronoItem, b: PostChronoItem): number {
  const dayA = resolveEffectivePostDay(a);
  const dayB = resolveEffectivePostDay(b);
  if (dayA !== dayB) return dayA > dayB ? -1 : 1;

  const tsA = resolveSameDayIsoTimestamp(a, dayA);
  const tsB = resolveSameDayIsoTimestamp(b, dayB);
  const tsCmp = compareIsoTimestampDesc(tsA, tsB);
  if (tsCmp !== 0) return tsCmp;

  const seriesA = typeof a.series === 'string' ? a.series.trim() : '';
  const seriesB = typeof b.series === 'string' ? b.series.trim() : '';
  const hasSeriesA = seriesA ? 0 : 1;
  const hasSeriesB = seriesB ? 0 : 1;
  if (hasSeriesA !== hasSeriesB) return hasSeriesA - hasSeriesB;

  if (seriesA !== seriesB) return seriesA < seriesB ? -1 : 1;

  const orderA =
    typeof a.seriesOrder === 'number' && Number.isFinite(a.seriesOrder)
      ? a.seriesOrder
      : Number.POSITIVE_INFINITY;
  const orderB =
    typeof b.seriesOrder === 'number' && Number.isFinite(b.seriesOrder)
      ? b.seriesOrder
      : Number.POSITIVE_INFINITY;
  if (orderA !== orderB) return orderA < orderB ? -1 : 1;

  const titleCmp = a.title.localeCompare(b.title, 'zh-CN');
  if (titleCmp !== 0) return titleCmp < 0 ? -1 : 1;

  if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
  return 0;
}
