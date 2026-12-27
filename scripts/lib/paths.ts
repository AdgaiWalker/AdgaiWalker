/**
 * paths — 仓库内脚本路径的唯一真相源
 * 依赖：node:fs / node:path / node:url
 * 被调用：generate-content / build-web / prerender / verify 等
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SecondaryLocale } from '@walker/shared/i18n';

/** scripts/lib → 仓库根 */
export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

export const contentLogDir = path.join(repoRoot, 'content/log');
export const contentWorkflowsDir = path.join(repoRoot, 'content/workflows');
export const workflowManifestSignaturePath = path.join(
  contentWorkflowsDir,
  'manifest-signature.json',
);
export const webGeneratedDir = path.join(repoRoot, 'apps/web/src/generated');
export const webGeneratedPostsDir = path.join(webGeneratedDir, 'posts');
export const webGeneratedVersionsDir = path.join(webGeneratedDir, 'versions');
export const contentJsonPath = path.join(webGeneratedDir, 'content.json');
export const contentIndexJsonPath = path.join(webGeneratedDir, 'content-index.json');
export const contentBodiesJsonPath = path.join(webGeneratedDir, 'content-bodies.json');
export const articleVersionsJsonPath = path.join(webGeneratedDir, 'article-versions.json');
export const articleVersionsMetaJsonPath = path.join(webGeneratedDir, 'versions-meta.json');
export const buildMetaJsonPath = path.join(webGeneratedDir, 'build-meta.json');
export function postShardJsonPath(slug: string): string {
  return path.join(webGeneratedPostsDir, `${slug}.json`);
}
export function articleVersionShardJsonPath(slug: string): string {
  return path.join(webGeneratedVersionsDir, `${slug}.json`);
}
export function contentTranslationsJsonPath(locale: SecondaryLocale): string {
  return path.join(webGeneratedDir, `content-i18n-${locale}.json`);
}
export function contentTranslationDir(locale: SecondaryLocale): string {
  return path.join(contentLogDir, locale);
}
/** 知识图谱产物（PRD-KNOWLEDGE-GRAPH §5.1）：web / api / agent 共读一份 */
export const graphJsonPath = path.join(webGeneratedDir, 'graph.json');
export const webDistDir = path.join(repoRoot, 'apps/web/dist');
/** 架构门禁的基线（已知债务快照，**不是**架构真相 —— 见 PRD-CODE-GRAPH §门禁策略） */
export const architectureBaselinePath = path.join(repoRoot, 'scripts/architecture-baseline.json');

export function fromRoot(...segments: string[]): string {
  return path.join(repoRoot, ...segments);
}

/** 读取 apps/api/.env 键值（仅进内存，不自动注入 process.env；文件不存在返回空对象）。 */
export function readApiEnv(root = repoRoot): Record<string, string> {
  const envFile = path.join(root, 'apps/api/.env');
  const out: Record<string, string> = {};
  if (!fs.existsSync(envFile)) return out;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
    out[key] = val;
  }
  return out;
}
