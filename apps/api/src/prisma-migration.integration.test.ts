import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../../..');
const apiDir = path.join(root, 'apps/api');

function resolveBin(name: 'prisma' | 'tsx'): { cmd: string; prefixArgs: string[] } {
  const suffix = process.platform === 'win32' ? '.cmd' : '';
  const apiBin = path.join(apiDir, 'node_modules/.bin', `${name}${suffix}`);
  if (fs.existsSync(apiBin)) return { cmd: apiBin, prefixArgs: [] };
  const rootBin = path.join(root, 'node_modules/.bin', `${name}${suffix}`);
  if (fs.existsSync(rootBin)) return { cmd: rootBin, prefixArgs: [] };
  return { cmd: 'pnpm', prefixArgs: ['exec', name] };
}

async function execAsync(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ status: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      env,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    return { status: 0, stdout, stderr };
  } catch (error: unknown) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string };
    return {
      status: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? String(error),
    };
  }
}

function runPrismaEnv(subcommand: 'migrate' | 'baseline', file: string) {
  const tsx = resolveBin('tsx');
  return execAsync(
    tsx.cmd,
    [...tsx.prefixArgs, path.join(root, 'scripts/prisma-env.ts'), subcommand],
    root,
    { ...process.env, DATABASE_URL: `file:${file}`, WALKER_DB_PROVIDER: 'sqlite' },
  );
}

function runPrisma(args: string[], file: string) {
  const prisma = resolveBin('prisma');
  return execAsync(
    prisma.cmd,
    [...prisma.prefixArgs, ...args],
    apiDir,
    { ...process.env, DATABASE_URL: `file:${file}`, WALKER_DB_PROVIDER: 'sqlite' },
  );
}

describe('SQLite 版本迁移', () => {
  it.concurrent('空库部署可重复', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-migrate-fresh-'));
    const fresh = path.join(dir, 'fresh.db');
    try {
      expect((await runPrismaEnv('migrate', fresh)).status).toBe(0);
      expect((await runPrisma(['migrate', 'deploy', '--schema', 'prisma/schema.prisma'], fresh)).status).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.concurrent('现有库保留数据后才能建立基线，且全部约束保持有效', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-migrate-existing-'));
    const existing = path.join(dir, 'existing.db');
    let client: PrismaClient | undefined;
    try {
      fs.closeSync(fs.openSync(existing, 'wx'));
      const pushed = await runPrisma([
        'db', 'execute', '--url', `file:${existing}`,
        '--file', 'prisma/migrations/20260922000000_sqlite_baseline/migration.sql',
      ], existing);
      expect(pushed.status, pushed.stderr).toBe(0);

      client = new PrismaClient({ datasources: { db: { url: `file:${existing}` } } });
      await client.likeCounter.create({ data: { path: '/migration-evidence', count: 7 } });
      await client.$executeRawUnsafe(
        "INSERT INTO AgentUnit (id, name, icon, isSystem, modelId, prompt, createdAt, updatedAt) VALUES ('old-agent', '旧角色', 'bot', 0, 'deepseek-chat', '旧提示', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      );
      await client.$executeRawUnsafe(
        "INSERT INTO AgentRun (id, agentId, instruction, output, model, createdAt) VALUES ('old-run', 'old-agent', '旧输入', '旧输出', 'deepseek-chat', CURRENT_TIMESTAMP)",
      );
      await client.$executeRawUnsafe(
        "INSERT INTO Seed (id, title, createdAt, updatedAt) VALUES ('old-seed', '旧作品关联', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      );
      await client.$executeRawUnsafe(
        "INSERT INTO Execution (id, seedId, createdAt, updatedAt) VALUES ('old-execution', 'old-seed', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      );
      await client.$executeRawUnsafe(
        "INSERT INTO Submission (id, executionId, idempotencyKey, title, manifestPath, coreViewpoint, protectedClaims, createdAt, updatedAt) VALUES ('old-submission', 'old-execution', 'old-submission-key', '旧工作站文章', 'legacy/manifest.json', '旧观点', '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      );
      await client.$executeRawUnsafe(
        "INSERT INTO Publication (id, submissionId, channel, artifactHash, status, createdAt, updatedAt) VALUES ('old-publication', 'old-submission', 'WEBSITE', 'old-artifact-hash', 'PREPARED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      );
      await client.$disconnect();
      client = undefined;

      expect((await runPrisma(['migrate', 'deploy', '--schema', 'prisma/schema.prisma'], existing)).status).not.toBe(0);
      expect((await runPrisma([
        'migrate', 'resolve', '--applied', '20260922000000_sqlite_baseline', '--schema', 'prisma/schema.prisma',
      ], existing)).status).toBe(0);
      expect((await runPrisma(['migrate', 'deploy', '--schema', 'prisma/schema.prisma'], existing)).status).toBe(0);
      expect((await runPrisma(['migrate', 'deploy', '--schema', 'prisma/schema.prisma'], existing)).status).toBe(0);

      client = new PrismaClient({ datasources: { db: { url: `file:${existing}` } } });
      const contentLifecycleTables = await client.$queryRawUnsafe<Array<{ name: string }>>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ContentChange', 'ContentRelease') ORDER BY name",
      );
      expect(contentLifecycleTables.map((row) => row.name)).toEqual(['ContentChange', 'ContentRelease']);
      expect((await client.likeCounter.findUnique({ where: { path: '/migration-evidence' } }))?.count).toBe(7);
      expect((await client.agentRun.findUnique({ where: { id: 'old-run' } }))?.output).toBe('旧输出');
      expect(await client.submission.findUnique({ where: { id: 'old-submission' } })).toMatchObject({
        idempotencyKey: 'old-submission-key', manifestPath: 'legacy/manifest.json',
      });
      expect(await client.publication.findUnique({ where: { id: 'old-publication' } })).toMatchObject({
        submissionId: 'old-submission', artifactHash: 'old-artifact-hash', status: 'PREPARED',
      });
      await expect(client.agentUnit.delete({ where: { id: 'old-agent' } })).rejects.toThrow();
      expect(await client.agentRun.count({ where: { id: 'old-run' } })).toBe(1);
      expect(await client.agentRevision.count()).toBe(0);
      const revision = await client.agentRevision.create({
        data: {
          id: 'revision-1', agentId: 'old-agent', version: 1, prompt: '旧提示',
          modelId: 'deepseek-chat', toolProfile: {}, schemaVersion: 1, configHash: 'hash-1',
        },
      });
      await expect(client.agentRevision.create({
        data: {
          id: 'revision-duplicate', agentId: 'old-agent', version: 1, prompt: '新提示',
          modelId: 'deepseek-chat', toolProfile: {}, schemaVersion: 1, configHash: 'hash-2',
        },
      })).rejects.toThrow();
      const run = {
        kind: 'TEST', origin: 'ADMIN', actor: 'owner', actorScope: 'owner',
        agentRevisionId: revision.id, requestKey: 'same-request', inputHash: 'a'.repeat(64),
      };
      await client.executionRun.create({ data: { id: 'run-1', ...run } });
      await expect(client.executionRun.create({ data: { id: 'run-duplicate', ...run } })).rejects.toThrow();
      // V08：AssistantRun 匿名 hash + requestKey 幂等（重复发送返回原 run，不重复计请求）
      const assistantRun = {
        sessionId: 's-mig', question: '迁移验证', answer: '答', citations: '[]',
        aiUsedFlag: true, elapsedMs: 1, source: 'assistant-panel',
        anonIdHash: 'anon-hash-mig', requestKey: 'rk-migration-1',
      };
      await client.assistantRun.create({ data: { id: 'assistant-run-1', ...assistantRun } });
      await expect(client.assistantRun.create({ data: { id: 'assistant-run-dup', ...assistantRun } })).rejects.toThrow();
      // 旧库行（V08 之前的 AssistantRun）列可空，迁移不重置既有数据
      await client.assistantRun.create({
        data: { id: 'assistant-run-legacy', sessionId: 's-legacy', question: '旧问题', answer: '旧答', citations: '[]', aiUsedFlag: false, elapsedMs: 1, source: 'assistant-panel' },
      });
    } finally {
      await client?.$disconnect();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.concurrent('数据库结构漂移时拒绝推进', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-migrate-drift-'));
    const drifted = path.join(dir, 'drifted.db');
    let client: PrismaClient | undefined;
    try {
      fs.closeSync(fs.openSync(drifted, 'wx'));
      expect((await runPrisma(['migrate', 'deploy', '--schema', 'prisma/schema.prisma'], drifted)).status).toBe(0);
      client = new PrismaClient({ datasources: { db: { url: `file:${drifted}` } } });
      await client.$executeRawUnsafe('ALTER TABLE AgentUnit ADD COLUMN unexpected TEXT');
      await client.$disconnect();
      client = undefined;

      const rejected = await runPrismaEnv('migrate', drifted);
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain('拒绝修改数据库');
    } finally {
      await client?.$disconnect();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
