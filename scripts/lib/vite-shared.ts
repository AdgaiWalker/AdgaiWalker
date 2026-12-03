/**
 * 前端构建与本地开发代理共享配置（apps/web 与 apps/admin 共用）。
 *
 * 保持纯结构类型，不依赖 vite 包，以便 scripts/tsconfig.json 独立 typecheck；
 * `/api` 代理必须固定 `changeOrigin: false`，配合后端 SameOriginMiddleware 校验。
 */
import path from 'node:path';

export interface ViteAliasEntry {
  find: RegExp;
  replacement: string;
}

/** 精确正则匹配 @walker/shared 与各子路径，避免前缀误命中 `@walker/shared/*`。 */
export function sharedPackageAliases(repoRootDir: string): ViteAliasEntry[] {
  const sharedSrc = path.resolve(repoRootDir, 'packages/shared/src');
  return [
    { find: /^@walker\/shared$/, replacement: path.join(sharedSrc, 'index.ts') },
    { find: /^@walker\/shared\/content$/, replacement: path.join(sharedSrc, 'content.ts') },
    { find: /^@walker\/shared\/graph$/, replacement: path.join(sharedSrc, 'graph.ts') },
    { find: /^@walker\/shared\/assistant$/, replacement: path.join(sharedSrc, 'assistant.ts') },
    { find: /^@walker\/shared\/ops$/, replacement: path.join(sharedSrc, 'content-change.ts') },
    { find: /^@walker\/shared\/code-analysis$/, replacement: path.join(sharedSrc, 'entry-code-analysis.ts') },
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
