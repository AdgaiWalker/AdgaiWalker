import { defineConfig } from 'vitest/config';
import fs from 'node:fs';
import path from 'node:path';

// 加载 apps/api/.env 供本地默认值，但 DATABASE_URL 一律改写到独立测试库：
// 测试绝不写开发库（apps/api/data/walker.db）或生产库。
// API_TEST_DB_URL 仅接受绝对路径、以 .test.db 结尾的独立 SQLite 测试文件。
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && !process.env[m[1].trim()]) {
      let value = m[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[m[1].trim()] = value;
    }
  }
}

const testDbUrl =
  process.env.API_TEST_DB_URL?.trim() ||
  `file:${path.join(__dirname, 'data', 'walker.test.db')}`;
if (!testDbUrl.startsWith('file:') || !path.isAbsolute(testDbUrl.slice(5)) || !testDbUrl.endsWith('.test.db')) {
  throw new Error('API_TEST_DB_URL 必须是绝对路径的独立 SQLite .test.db 文件');
}
process.env.DATABASE_URL = testDbUrl;
process.env.WALKER_DB_PROVIDER = 'sqlite';
// G03 资源门禁：测试机（CI/开发 Mac）余量不代表 2C2G 目标盒子，显式解除该门；
// 生产默认仍为 512MB（resolveMinFreeMemoryMb 无覆盖时取默认）。这是运维配置路径，不是兼容代码。
if (!process.env.WALKER_MEMORY_HEADROOM_MB) {
  process.env.WALKER_MEMORY_HEADROOM_MB = '0';
}
if (!process.env.WALKER_JEV_FAST_PATH_ENABLED) {
  process.env.WALKER_JEV_FAST_PATH_ENABLED = 'false';
}

const DB_SHARED_TEST_FILES = [
  'src/adapters/prisma-conversation-query.repository.integration.test.ts',
  'src/adapters/prisma-conversation.repository.test.ts',
  'src/assistant/public-assistant.controller.integration.test.ts',
  'src/content-admin/content-project-boundary.kernel.integration.test.ts',
  'src/content-ledger/content-ledger.integration.test.ts',
  'src/content-mutation/content-mutation-bypass-audit.kernel.integration.test.ts',
  'src/content-release/article-version-history.kernel.integration.test.ts',
  'src/content-release/content-release-cancel.kernel.integration.test.ts',
  'src/content-release/content-release-lock.kernel.integration.test.ts',
  'src/content-release/content-release-panel.kernel.integration.test.ts',
  'src/content-release/content-release-preflight.kernel.integration.test.ts',
  'src/content-release/content-release-reconcile.kernel.integration.test.ts',
  'src/content-release/content-release-snapshot-sync.kernel.integration.test.ts',
  'src/content-release/content-release-stages.kernel.integration.test.ts',
  'src/content-release/content-release-verify.kernel.integration.test.ts',
  'src/content-release/content-release.integration.test.ts',
  'src/content-sync/content-sync.integration.test.ts',
  'src/kernel.integration.test.ts',
  'src/log-resources/conversation-deletion.kernel.integration.test.ts',
  'src/log-resources/conversation-deletion.restore.integration.test.ts',
  'src/log-resources/conversation-query.kernel.integration.test.ts',
  'src/log-resources/deletion-manifest-replay.service.test.ts',
  'src/log-resources/log-maintenance.cli.test.ts',
  'src/log-resources/log-resource.kernel.integration.test.ts',
  'src/log-resources/log-retention-cleanup.integration.test.ts',
  'src/observability/runtime-monitor.integration.test.ts',
  'src/operations/activity.integration.test.ts',
  'src/operations/operations.kernel.integration.test.ts',
  'src/recovery-order.g02.kernel.integration.test.ts',
];

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30000,
    projects: [
      {
        extends: true,
        test: {
          name: 'db-shared',
          include: DB_SHARED_TEST_FILES,
          fileParallelism: false,
          globalSetup: ['./vitest.global-setup.ts'],
          env: {
            DATABASE_URL: testDbUrl,
          },
        },
      },
      {
        extends: true,
        test: {
          name: 'unit-parallel',
          include: ['src/**/*.test.ts'],
          exclude: [...DB_SHARED_TEST_FILES, '**/node_modules/**', '**/dist/**'],
          fileParallelism: true,
          env: {
            DATABASE_URL: testDbUrl,
          },
        },
      },
    ],
  },
});
