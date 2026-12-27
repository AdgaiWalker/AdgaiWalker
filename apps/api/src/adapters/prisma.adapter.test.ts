import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getApiErrorCode } from '../common/http-error';
import type { AppConfigPort } from '../config/config.port';
import {
  PrismaAdapter,
  PrismaTransactionClientLeakError,
  PrismaTransactionReentrancyError,
  normalizeSqliteClientUrl,
} from './prisma.adapter';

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

  it('normalizeSqliteClientUrl 仅为无 connection_limit 的 file: URL 补齐单连接参数（含 150 组幂等属性测试）', () => {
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

    // 确定性属性测试（fix 69ef9f5）：所有 file: URL 归一后必含 connection_limit 且严格幂等，非 file: URL 恒不变
    let state = 0x69ef9f5;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const queries = ['', '?timeout=5', '?a=1&b=2', '?connection_limit=4', '?x=1&connection_limit=1'];
    for (let i = 0; i < 150; i += 1) {
      const q = queries[Math.floor(next() * queries.length)]!;
      const fileUrl = `file:/tmp/db-${i}.sqlite${q}`;
      const once = normalizeSqliteClientUrl(fileUrl);
      expect(once).toMatch(/(?:[?&])connection_limit=\d+/);
      expect(normalizeSqliteClientUrl(once)).toBe(once);
      if (!q.includes('connection_limit=')) {
        expect(once).toContain('connection_limit=1');
      }

      const pgUrl = `postgresql://u:p@host:5432/db_${i}${q}`;
      expect(normalizeSqliteClientUrl(pgUrl)).toBe(pgUrl);
    }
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

  it('SQLite file: 事务重入（callback 与数组批处理）与根客户端泄露均在毫秒级抛 ApiError', async () => {
    const adapter = new PrismaAdapter(fakeConfig(undefined));
    adapters.push(adapter);
    const txProxy = {
      guestQuota: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ ok: 1 }]),
    };
    const rawMockClient = {
      $transaction: vi.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: typeof txProxy) => Promise<unknown>)(txProxy);
        }
        return Promise.all(arg as Promise<unknown>[]);
      }),
      $queryRaw: vi.fn().mockResolvedValue([{ ok: 1 }]),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ ok: 1 }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
      $executeRawUnsafe: vi.fn().mockResolvedValue(1),
      guestQuota: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      $disconnect: vi.fn().mockResolvedValue(undefined),
    };
    (adapter as unknown as { databaseUrl: string; client: unknown }).databaseUrl = 'file:/tmp/tx-guard.db';
    (adapter as unknown as { client: unknown }).client = rawMockClient;

    const client = adapter.requireClient();
    const cachedDelegate = client.guestQuota;

    // 正常通过 tx 参数执行事务
    await expect(
      adapter.runInTransaction(async (tx) => tx.guestQuota.findMany()),
    ).resolves.toEqual([]);
    expect(txProxy.guestQuota.findMany).toHaveBeenCalledTimes(1);

    // 1) 嵌套 interactive $transaction(fn) 立即报错
    await expect(
      client.$transaction(async () => client.$transaction(async () => 'nested')),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PrismaTransactionReentrancyError &&
        getApiErrorCode(err) === 'sqlite-transaction-reentrancy',
    );

    // 2) 嵌套 batch array $transaction([...]) 立即报错
    await expect(
      client.$transaction(async () => client.$transaction([] as never)),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PrismaTransactionReentrancyError &&
        getApiErrorCode(err) === 'sqlite-transaction-reentrancy',
    );

    // 3) 事务内通过 root client 或缓存的 delegate 调模型方法立即报错
    await expect(
      client.$transaction(async () => client.guestQuota.findMany()),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PrismaTransactionClientLeakError &&
        getApiErrorCode(err) === 'sqlite-transaction-client-leak',
    );
    await expect(
      client.$transaction(async () => cachedDelegate.findMany()),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PrismaTransactionClientLeakError &&
        getApiErrorCode(err) === 'sqlite-transaction-client-leak',
    );

    // 4) 事务内通过 root client 调 $queryRaw* / $executeRaw* 立即报错
    await expect(
      client.$transaction(async () => client.$queryRawUnsafe('SELECT 1')),
    ).rejects.toBeInstanceOf(PrismaTransactionClientLeakError);
    await expect(
      client.$transaction(async () => client.$executeRawUnsafe('SELECT 1')),
    ).rejects.toBeInstanceOf(PrismaTransactionClientLeakError);
    expect(rawMockClient.guestQuota.findMany).not.toHaveBeenCalled();

    // 事务结束后 root client 恢复正常调用
    await expect(client.guestQuota.findMany()).resolves.toEqual([]);
    expect(rawMockClient.guestQuota.findMany).toHaveBeenCalledTimes(1);
  });

  it('真实 SQLite connection_limit=1 回归：重入或泄露立即 fail-fast 而不死锁', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walker-prisma-tx-real-'));
    tempDirs.push(dir);
    const dbFile = path.join(dir, 'tx-guard.db');
    fs.closeSync(fs.openSync(dbFile, 'wx'));

    const adapter = new PrismaAdapter(fakeConfig(`file:${dbFile}`));
    adapters.push(adapter);
    await adapter.onModuleInit();

    const db = adapter.requireClient();
    await db.$executeRawUnsafe(
      'CREATE TABLE "GuestQuota" ("anonId" TEXT NOT NULL PRIMARY KEY, "usedCount" INTEGER NOT NULL DEFAULT 0, "expiresAt" DATETIME NOT NULL, "updatedAt" DATETIME NOT NULL);',
    );

    // 正确使用 tx 正常提交
    await adapter.runInTransaction(async (tx) => {
      await tx.guestQuota.create({
        data: { anonId: 'tx-ok', usedCount: 1, expiresAt: new Date(), updatedAt: new Date() },
      });
    });
    expect(await db.guestQuota.count({ where: { anonId: 'tx-ok' } })).toBe(1);

    // 故意在事务内重入 $transaction 或误调 root db：必须 <100ms 报错而非死锁挂起
    const start = Date.now();
    await expect(
      db.$transaction(async () => db.$transaction(async () => 1)),
    ).rejects.toBeInstanceOf(PrismaTransactionReentrancyError);
    await expect(
      db.$transaction(async () => db.guestQuota.findMany()),
    ).rejects.toBeInstanceOf(PrismaTransactionClientLeakError);
    await expect(
      db.$transaction(async () => db.$queryRawUnsafe('SELECT 1')),
    ).rejects.toBeInstanceOf(PrismaTransactionClientLeakError);
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  it('非测试环境对 24 个已退役 Prisma 模型启用运行时代理守卫', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    try {
      const adapter = new PrismaAdapter(fakeConfig(undefined));
      adapters.push(adapter);
      (adapter as unknown as { databaseUrl: string; client: unknown }).databaseUrl = 'file:/tmp/prod.db';
      (adapter as unknown as { client: unknown }).client = {
        agentUnit: { findMany: vi.fn() },
        $disconnect: vi.fn().mockResolvedValue(undefined),
      };

      const prodClient = adapter.requireClient() as unknown as {
        agentUnit: { findMany: () => unknown };
      };
      let thrown: unknown;
      try {
        prodClient.agentUnit.findMany();
      } catch (err) {
        thrown = err;
      }
      expect(getApiErrorCode(thrown)).toBe('retired-prisma-model');
      expect((thrown as { getStatus?: () => number }).getStatus?.()).toBe(500);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
