/**
 * 正文内容按需索引 —— 绑定 generated/content-bodies.json，供详情页、图谱与全文检索按需加载；
 * 同时支持 R2 实时正文包热替换，让后台修改正文后 1~2 秒内前台立即呈现。
 */
import data from './generated/content-bodies.json';
import { notifyBodiesChanged } from './lib/content-events';

const raw = data as { bodies?: Record<string, string> };
const staticBodies: Record<string, string> = raw.bodies ?? {};
let bodies: Record<string, string> = staticBodies;

/** 接入 R2 实时正文包后替换正文表并通知订阅组件重算 Markdown/TOC/反链。 */
export function applyLiveContentBodies(nextBodies: Record<string, string>): void {
  bodies = { ...nextBodies };
  notifyBodiesChanged();
}

/** 仅用于测试重置回静态打包基线。 */
export function resetContentBodiesToStatic(): void {
  bodies = staticBodies;
  notifyBodiesChanged();
}

export function getPostBodyBySlug(slug: string): string {
  return bodies[slug] ?? '';
}

export function getAllPostBodies(): Record<string, string> {
  return bodies;
}
