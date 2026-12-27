/**
 * 逛时间线规则（按有效活跃年份分组）
 */
import { resolveEffectivePostDay } from '@walker/shared/content';
import { parseIsoDate } from './format';

export type TimelineItem = {
  slug: string;
  title: string;
  date: string;
  revisedAt?: string;
  series?: string;
  seriesOrder?: number | null;
  summary?: string;
  type: string;
  tags: string[];
};

export function groupPostsByYear<T extends TimelineItem>(items: readonly T[]): { year: number; items: T[] }[] {
  const map = new Map<number, T[]>();
  for (const item of items) {
    const effectiveDay = resolveEffectivePostDay(item);
    let year = 0;
    if (/^\d{4}/.test(effectiveDay)) {
      year = Number(effectiveDay.slice(0, 4));
    } else {
      const d = parseIsoDate(item.date);
      year = Number.isNaN(d.getTime()) ? 0 : d.getFullYear();
    }
    const list = map.get(year) ?? [];
    list.push(item);
    map.set(year, list);
  }
  return [...map.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, group]) => ({ year, items: group }));
}
