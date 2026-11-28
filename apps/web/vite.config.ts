import { execSync } from 'node:child_process';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const UTF8_MIME_RE = /^(?:text\/(?:plain|markdown|xml)|application\/(?:xml|rss\+xml|json|feed\+json))(?:\s*;.*)?$/i;

function withUtf8Charset<T>(value: T): T {
  if (typeof value !== 'string') return value;
  if (!UTF8_MIME_RE.test(value) || /;\s*charset=/i.test(value)) return value;
  return `${value}; charset=utf-8` as T;
}

function patchResponseCharset(res: ServerResponse): void {
  const origSetHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) => {
    if (name.toLowerCase() === 'content-type') {
      return origSetHeader(name, withUtf8Charset(value));
    }
    return origSetHeader(name, value);
  }) as typeof res.setHeader;

  const origWriteHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
  res.writeHead = ((statusCode: number, reasonOrHeaders?: unknown, maybeHeaders?: unknown) => {
    const patchHeaders = (headers: unknown) => {
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return headers;
      const record = { ...(headers as Record<string, unknown>) };
      for (const key of Object.keys(record)) {
        if (key.toLowerCase() === 'content-type') {
          record[key] = withUtf8Charset(record[key]);
        }
      }
      return record;
    };
    if (typeof reasonOrHeaders === 'string') {
      return origWriteHead(statusCode, reasonOrHeaders, patchHeaders(maybeHeaders));
    }
    return origWriteHead(statusCode, patchHeaders(reasonOrHeaders));
  }) as typeof res.writeHead;
}

/** 修复 sirv 裸发 text/plain & text/markdown 缺 charset 导致浏览器按系统编码乱码的问题，并在 dev 中直出静态协议文件。 */
function utf8TextAndProtocolPlugin(): Plugin {
  return {
    name: 'utf8-text-and-protocol',
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        patchResponseCharset(res);
        next();
      });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        patchResponseCharset(res);
        const rawUrl = req.url?.split('?')[0] ?? '';
        const isTxt = rawUrl === '/llms.txt' || rawUrl === '/llms-full.txt';
        const isMd = /^\/posts\/[^/]+\/index\.md$/.test(rawUrl);
        if ((req.method === 'GET' || req.method === 'HEAD') && (isTxt || isMd)) {
          let decodedPath = rawUrl;
          try { decodedPath = decodeURIComponent(rawUrl); } catch { /* keep rawUrl */ }
          const distRoot = path.resolve(root, 'dist');
          const candidate = path.resolve(distRoot, decodedPath.slice(1));
          if (candidate.startsWith(distRoot + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            res.setHeader('Content-Type', isMd ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(candidate));
            return;
          }
        }
        next();
      });
    },
  };
}

const root = path.dirname(fileURLToPath(import.meta.url));

function resolveBuildVersion(): string {
  const fromEnv =
    process.env.WALKER_BUILD_VERSION?.trim() ||
    process.env.VERCEL_GIT_COMMIT_SHA?.trim().slice(0, 7);
  if (fromEnv) return fromEnv;
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() || 'dev';
  } catch {
    return 'dev';
  }
}

/** 生成静态 dist/version.json（dev 中同路径返回），让静态站切回时能静默提示更新。 */
function emitVersionJson(version: string): Plugin {
  const payload = `${JSON.stringify({ version })}\n`;
  return {
    name: 'web-version-json',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(payload);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: payload });
    },
  };
}

const buildVersion = resolveBuildVersion();

export default defineConfig({
  plugins: [react(), utf8TextAndProtocolPlugin(), emitVersionJson(buildVersion)],
  publicDir: path.resolve(root, '../../public'),
  define: {
    __WEB_BUILD_VERSION__: JSON.stringify(buildVersion),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react-router')) return 'vendor-router';
          if (
            id.includes('node_modules/react-dom') ||
            id.includes('node_modules/react/') ||
            id.includes('node_modules/scheduler')
          ) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/lucide-react')) return 'vendor-icons';
          if (id.includes('node_modules/marked') || id.includes('node_modules/dompurify')) {
            return 'vendor-markdown';
          }
          if (id.includes('/src/generated/content.json')) return 'data-content';
          return undefined;
        },
      },
    },
  },
  resolve: {
    alias: {
      '@walker/shared': path.resolve(root, '../../packages/shared/src/index.ts'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: false,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
    },
    fs: {
      allow: [root, path.resolve(root, '../..')],
    },
  },
});
