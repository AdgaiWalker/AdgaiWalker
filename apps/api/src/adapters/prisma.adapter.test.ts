import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigPort } from '../config/config.port';
import { PrismaAdapter, normalizeSqliteClientUrl } from './prisma.adapter';

function fakeConfig(databaseUrl: string | undefined): AppConfigPort {
  return {
    getDatabaseUrl: () => databaseUrl,
    isAiEnabled: () => false,
  };
}

describe('PrismaAdapter SQLite WAL 初始化', () => {
  const adapters: PrismaAdapter[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const adapter of adapters.splice(0)) {
      await adapter.onModuleDestroy();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizeSqliteClientUrl 仅为无 connection_limit 的 file: URL 补齐单连接参数', () => {
    expect(normalizeSqliteClientUrl('file:/tmp/a.db')).toBe('file:/tmp/a.db?connection_limit=1');
    expect(normalizeSqliteClientUrl('file:/tmp/a.db?socket_timeout=5')).toBe(
      'file:/tmp/a.db?socket_timeout=5&connection_limit=1',
    );
    expect(normalizeSqliteClientUrl('file:/tmp/a.db?connection_limit=2')).toBe(
      'file:/tmp/a.db?connection_limit=2',
    );
    expect(normalizeSqliteClientUrl('postgresql://user:pass@localhost:5432/db')).toBe(
      'postgresql://user:pass@localhost:5432/db',
    );
  });

  it('file: SQLite 库在 onModuleInit 时开启 WAL、synchronous=NORMAL 与 busy_timeout=5000，且并发读取仍保持同一连接 PRAGMA', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-prisma-wal-'));
    tempDirs.push(dir);
    const dbFile = path.join(dir, 'wal.db');
    fs.closeSync(fs.openSync(dbFile, 'wx'));

    const adapter = new PrismaAdapter(fakeConfig(`file:${dbFile}`));
    adapters.push(adapter);
    await adapter.onModuleInit();

    const client = adapter.getClient()!;
    for (let round = 0; round < 3; round += 1) {
      const [journal, sync, timeout, tempStore, cacheSize, mmapSize] = await Promise.all([
        client.$queryRawUnsafe<Array<{ journal_mode: string }>>('PRAGMA journal_mode;'),
        client.$queryRawUnsafe<Array<{ synchronous: number }>>('PRAGMA synchronous;'),
        client.$queryRawUnsafe<Array<{ timeout: number }>>('PRAGMA busy_timeout;'),
        client.$queryRawUnsafe<Array<{ temp_store: number }>>('PRAGMA temp_store;'),
        client.$queryRawUnsafe<Array<{ cache_size: number }>>('PRAGMA cache_size;'),
        client.$queryRawUnsafe<Array<{ mmap_size: number }>>('PRAGMA mmap_size;'),
      ]);

      expect(journal[0]?.journal_mode?.toLowerCase()).toBe('wal');
      expect(Number(sync[0]?.synchronous)).toBe(1);
      expect(Number(timeout[0]?.timeout)).toBe(5000);
      expect(Number(tempStore[0]?.temp_store)).toBe(2);
      expect(Number(cacheSize[0]?.cache_size)).toBe(-16000);
      expect(Number(mmapSize[0]?.mmap_size)).toBe(67108864);
    }
  });

  it('未配置数据库或非 file: URL 时跳过 PRAGMA 且不报错', async () => {
    const emptyAdapter = new PrismaAdapter(fakeConfig(undefined));
    adapters.push(emptyAdapter);
    await expect(emptyAdapter.onModuleInit()).resolves.toBeUndefined();
    expect(emptyAdapter.getClient()).toBeNull();

    const nonFileAdapter = new PrismaAdapter(fakeConfig('postgresql://user:pass@localhost:5432/db'));
    adapters.push(nonFileAdapter);
    (nonFileAdapter as unknown as { client: { $queryRawUnsafe: ReturnType<typeof vi.fn>; $disconnect: ReturnType<typeof vi.fn> } }).client = {
      $queryRawUnsafe: vi.fn(),
      $disconnect: vi.fn(),
    };
    await expect(nonFileAdapter.onModuleInit()).resolves.toBeUndefined();
    expect(
      (nonFileAdapter.getClient() as unknown as { $queryRawUnsafe: ReturnType<typeof vi.fn> }).$queryRawUnsafe,
    ).not.toHaveBeenCalled();
  });

  it('只读库或 mock 客户端执行 PRAGMA 抛错时 fail-open 不阻断启动', async () => {
    const adapter = new PrismaAdapter(fakeConfig(undefined));
    adapters.push(adapter);
    (adapter as unknown as { databaseUrl: string; client: unknown }).databaseUrl = 'file:/tmp/readonly.db';
    (adapter as unknown as { client: unknown }).client = {
      $queryRawUnsafe: vi.fn().mockRejectedValue(new Error('attempt to write a readonly database')),
      $executeRawUnsafe: vi.fn().mockRejectedValue(new Error('readonly')),
      $disconnect: vi.fn().mockResolvedValue(undefined),
    };

    await expect(adapter.onModuleInit()).resolves.toBeUndefined();
  });
});
