import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import {
  createApiProxyConfig,
  createVersionJsonPlugin,
  resolveBuildVersion,
  sharedPackageAliases,
  sharedVendorManualChunk,
} from '../../scripts/lib/vite-shared';

const adminRoot = path.dirname(fileURLToPath(import.meta.url));
const buildVersion = resolveBuildVersion();

// 新后台仅通过同源 API 代理读取本站数据。
export default defineConfig({
  plugins: [react(), createVersionJsonPlugin('admin-version-json', buildVersion)],
  define: {
    __ADMIN_BUILD_VERSION__: JSON.stringify(buildVersion),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const vendor = sharedVendorManualChunk(id);
          if (vendor) return vendor;
          if (id.includes('node_modules/@tanstack/')) return 'vendor-query';
          if (id.includes('node_modules/mediabunny/')) return 'vendor-mediabunny';
          if (id.includes('node_modules/vue/') || id.includes('node_modules/@vue/')) {
            return 'vendor-editor-ui';
          }
          if (
            id.includes('node_modules/@milkdown/') ||
            id.includes('node_modules/prosemirror-') ||
            id.includes('node_modules/@codemirror/') ||
            id.includes('node_modules/codemirror/') ||
            id.includes('node_modules/@lezer/')
          ) {
            return 'vendor-editor';
          }
          return undefined;
        },
      },
    },
  },
  resolve: { alias: sharedPackageAliases(path.resolve(adminRoot, '../..')) },
  server: {
    host: '127.0.0.1',
    port: 5174,
    // 2026-10-29：站主要用 admin.iwalk.pro 打开后台，cloudflared 把该域名转到本机 5174。
    // 浏览器带的是 Host: admin.iwalk.pro，Vite 默认只认 localhost/127.0.0.1，会直接 403
    // "Blocked request. This host is not allowed."——不是 CF 拦的，也不是 API 拦的。
    // 只放行这一个域名，不写宽泛通配。
    allowedHosts: ['admin.iwalk.pro'],
    proxy: createApiProxyConfig(),
  },
});
