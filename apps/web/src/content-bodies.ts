/**
 * 正文内容按需索引 —— 绑定 generated/content-bodies.json，供详情页、图谱与全文检索按需加载。
 */
import data from './generated/content-bodies.json';

const raw = data as { bodies?: Record<string, string> };
const bodies: Record<string, string> = raw.bodies ?? {};

export function getPostBodyBySlug(slug: string): string {
  return bodies[slug] ?? '';
}

export function getAllPostBodies(): Record<string, string> {
  return bodies;
}
