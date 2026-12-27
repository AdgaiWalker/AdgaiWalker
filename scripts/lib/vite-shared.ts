/**
 * 前端构建与本地开发代理共享配置（apps/web 与 apps/admin 共用）。
 *
 * 保持纯结构类型，不依赖 vite 包，以便 scripts/tsconfig.json 独立 typecheck；
 * `/api` 代理必须固定 `changeOrigin: false`，配合后端 SameOriginMiddleware 校验。
 */
import { execFileSync } from 'node:child_process';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

export interface ViteAliasEntry {
  find: RegExp;
  replacement: string;
}

/** 精确正则匹配 @walker/shared/* 与 @walker/browser/* 各子路径，避免前缀误命中。 */
export function sharedPackageAliases(repoRootDir: string): ViteAliasEntry[] {
  const sharedSrc = path.resolve(repoRootDir, 'packages/shared/src');
  const browserSrc = path.resolve(repoRootDir, 'packages/browser/src');
  return [
    { find: /^@walker\/browser\/ux-guard$/, replacement: path.join(browserSrc, 'ux-guard.ts') },
    { find: /^@walker\/browser\/http$/, replacement: path.join(browserSrc, 'http.ts') },
    { find: /^@walker\/browser\/telemetry$/, replacement: path.join(browserSrc, 'telemetry.ts') },
    { find: /^@walker\/shared\/content$/, replacement: path.join(sharedSrc, 'entry-content.ts') },
    { find: /^@walker\/shared\/graph$/, replacement: path.join(sharedSrc, 'graph.ts') },
    { find: /^@walker\/shared\/assistant$/, replacement: path.join(sharedSrc, 'entry-assistant.ts') },
    { find: /^@walker\/shared\/ops$/, replacement: path.join(sharedSrc, 'entry-ops.ts') },
    { find: /^@walker\/shared\/code-analysis$/, replacement: path.join(sharedSrc, 'entry-code-analysis.ts') },
    { find: /^@walker\/shared\/media$/, replacement: path.join(sharedSrc, 'media.ts') },
    { find: /^@walker\/shared\/i18n$/, replacement: path.join(sharedSrc, 'entry-i18n.ts') },
    { find: /^@walker\/shared\/goodloop$/, replacement: path.join(sharedSrc, 'entry-goodloop.ts') },
    { find: /^@walker\/shared\/workflow$/, replacement: path.join(sharedSrc, 'workflow-pack.ts') },
    { find: /^@walker\/shared\/diff$/, replacement: path.join(sharedSrc, 'text-diff.ts') },
    { find: /^@walker\/shared\/guards$/, replacement: path.join(sharedSrc, 'entry-guards.ts') },
  ];
}

export function createApiProxyConfig(target = 'http://127.0.0.1:8788') {
  return {
    '/api': {
      target,
      changeOrigin: false,
      rewrite: (pathname: string) => pathname.replace(/^\/api/, ''),
    },
  };
}

/** 解析构建版本标识（环境变量优先，回落 git short HEAD 或 dev）。 */
export function resolveBuildVersion(options?: { includeVercelSha?: boolean }): string {
  const fromEnv =
    process.env.WALKER_BUILD_VERSION?.trim() ||
    (options?.includeVercelSha ? process.env.VERCEL_GIT_COMMIT_SHA?.trim().slice(0, 7) : undefined);
  if (fromEnv) return fromEnv;
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() || 'dev';
  } catch {
    return 'dev';
  }
}

/** 产出静态 dist/version.json（并在 dev 中同路径响应），供前端静默检测版本漂移。 */
export function createVersionJsonPlugin(name: string, version: string) {
  const payload = `${JSON.stringify({ version })}\n`;
  return {
    name,
    configureServer(server: {
      middlewares: { use: (route: string, fn: (_req: unknown, res: ServerResponse) => void) => void };
    }) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(payload);
      });
    },
    generateBundle(this: { emitFile: (asset: { type: 'asset'; fileName: string; source: string }) => void }) {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: payload });
    },
  };
}

/** React / Router / 图标公共拆包规则（web 与 admin 保持同一口径）。 */
export function sharedVendorManualChunk(id: string): string | undefined {
  if (id.includes('node_modules/react-router')) return 'vendor-router';
  if (
    id.includes('node_modules/react-dom') ||
    id.includes('node_modules/react/') ||
    id.includes('node_modules/scheduler')
  ) {
    return 'vendor-react';
  }
  if (id.includes('node_modules/lucide-react')) return 'vendor-icons';
  return undefined;
}
