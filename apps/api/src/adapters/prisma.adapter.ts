import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpStatus, Inject, Injectable, OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient, type Prisma } from '@prisma/client';
import { ApiError, storageUnavailable } from '../common/http-error';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';

export const RETIRED_PRISMA_MODELS = [
  'schemaMeta',
  'seed',
  'seedClueLink',
  'execution',
  'submission',
  'action',
  'reminderOccurrence',
  'reviewEntry',
  'publication',
  'conversationExportJob',
  'insightReport',
  'agentUnit',
  'agentRevision',
  'agentDeployment',
  'deploymentMember',
  'executionRun',
  'processRecord',
  'executionEvent',
  'authorizationGrant',
  'executionQuotaHold',
  'executionSchedule',
  'outbox',
  'skillRun',
  'agentRun',
] as const;

const RETIRED_PRISMA_MODEL_SET = new Set<string>(RETIRED_PRISMA_MODELS);
const RAW_METHOD_KEYS = new Set(['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']);
const PASSTHROUGH_KEYS = new Set(['$connect', '$disconnect', '$on', '$use', '$extends', 'then']);

export class PrismaTransactionReentrancyError extends ApiError {
  constructor() {
    super(
      'sqlite-transaction-reentrancy',
      HttpStatus.INTERNAL_SERVER_ERROR,
      'SQLite 单连接事务禁止重入 $transaction',
    );
  }
}

export class PrismaTransactionClientLeakError extends ApiError {
  constructor(operation: string) {
    super(
      'sqlite-transaction-client-leak',
      HttpStatus.INTERNAL_SERVER_ERROR,
      `SQLite 事务内禁止绕过 tx 参数直接调用根客户端（${operation}）`,
    );
  }
}

function isRetiredModelGuardEnabled(): boolean {
  return process.env.NODE_ENV !== 'test' && !process.env.VITEST;
}

export function normalizeSqliteClientUrl(url: string): string {
  if (!url.startsWith('file:')) return url;
  if (/(?:[?&])connection_limit=/.test(url)) return url;
  return url.includes('?') ? `${url}&connection_limit=1` : `${url}?connection_limit=1`;
}

@Injectable()
export class PrismaAdapter implements OnModuleInit, OnModuleDestroy {
  private client: PrismaClient | null = null;
  private readonly databaseUrl: string | undefined;
  private readonly sqliteTxStorage = new AsyncLocalStorage<{ depth: number }>();
  private cachedProxy: {
    raw: PrismaClient;
    sqliteGuard: boolean;
    retiredGuard: boolean;
    proxy: PrismaClient;
  } | null = null;

  constructor(@Inject(APP_CONFIG) config: AppConfigPort) {
    const url = config.getDatabaseUrl();
    this.databaseUrl = url;
    if (url) {
      this.client = new PrismaClient({ datasources: { db: { url: normalizeSqliteClientUrl(url) } } });
    }
  }

  async onModuleInit(): Promise<void> {
    await this.applySqlitePragmas();
  }

  private async applySqlitePragmas(): Promise<void> {
    if (!this.client || !this.databaseUrl?.startsWith('file:')) return;
    try {
      await this.client.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
      await this.client.$queryRawUnsafe('PRAGMA synchronous = NORMAL;');
      await this.client.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
      await this.client.$queryRawUnsafe('PRAGMA temp_store = MEMORY;');
      await this.client.$queryRawUnsafe('PRAGMA cache_size = -16000;');
      await this.client.$queryRawUnsafe('PRAGMA mmap_size = 67108864;');
    } catch {
      // fail-open：单元测试、只读库或 mock 客户端不阻断启动
    }
  }

  getClient(): PrismaClient | null {
    if (!this.client) return null;
    const sqliteGuard = Boolean(this.databaseUrl?.startsWith('file:'));
    const retiredGuard = isRetiredModelGuardEnabled();
    if (!sqliteGuard && !retiredGuard) {
      return this.client;
    }
    if (
      this.cachedProxy &&
      this.cachedProxy.raw === this.client &&
      this.cachedProxy.sqliteGuard === sqliteGuard &&
      this.cachedProxy.retiredGuard === retiredGuard
    ) {
      return this.cachedProxy.proxy;
    }
    const proxy = this.createGuardedClientProxy(this.client, sqliteGuard, retiredGuard);
    this.cachedProxy = { raw: this.client, sqliteGuard, retiredGuard, proxy };
    return proxy;
  }

  requireClient(): PrismaClient {
    const client = this.getClient();
    if (!client) throw storageUnavailable();
    return client;
  }

  runInTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.requireClient().$transaction(fn);
  }

  isWritable(): boolean {
    return this.client !== null;
  }

  async ping(): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) await this.client.$disconnect();
  }

  private createGuardedClientProxy(
    rawClient: PrismaClient,
    sqliteGuard: boolean,
    retiredGuard: boolean,
  ): PrismaClient {
    const storage = this.sqliteTxStorage;
    const delegateCache = new Map<string, object>();

    const getRetiredDelegateProxy = (modelName: string): object => {
      const existing = delegateCache.get(`retired:${modelName}`);
      if (existing) return existing;
      const throwRetired = () => {
        throw new ApiError(
          'retired-prisma-model',
          HttpStatus.INTERNAL_SERVER_ERROR,
          `禁止在生产路径访问已退役 Prisma 模型：${modelName}`,
        );
      };
      const proxy = new Proxy(
        {},
        {
          get(_t, delProp) {
            if (typeof delProp === 'symbol' || delProp === 'then') return undefined;
            return throwRetired;
          },
        },
      );
      delegateCache.set(`retired:${modelName}`, proxy);
      return proxy;
    };

    const getDelegateProxy = (modelName: string, rawDelegate: object): object => {
      const existing = delegateCache.get(modelName);
      if (existing) return existing;
      const proxy = new Proxy(rawDelegate, {
        get(delTarget, delProp) {
          if (typeof delProp === 'symbol' || delProp === 'then') {
            const val = Reflect.get(delTarget, delProp, delTarget);
            return typeof val === 'function' ? val.bind(delTarget) : val;
          }
          const member = Reflect.get(delTarget, delProp, delTarget);
          if (typeof member !== 'function') return member;
          return (...args: unknown[]) => {
            if (storage.getStore()) {
              throw new PrismaTransactionClientLeakError(`${modelName}.${String(delProp)}`);
            }
            return (member as (...a: unknown[]) => unknown).apply(delTarget, args);
          };
        },
      });
      delegateCache.set(modelName, proxy);
      return proxy;
    };

    return new Proxy(rawClient as unknown as object, {
      get(target, prop) {
        if (typeof prop === 'symbol' || PASSTHROUGH_KEYS.has(prop)) {
          const val = Reflect.get(target, prop, target);
          return typeof val === 'function' ? val.bind(target) : val;
        }
        if (sqliteGuard && prop === '$transaction') {
          return (...args: unknown[]) => {
            if (storage.getStore()) {
              throw new PrismaTransactionReentrancyError();
            }
            const origTx = Reflect.get(target, '$transaction', target);
            if (typeof origTx !== 'function') throw storageUnavailable();
            if (typeof args[0] === 'function') {
              return storage.run({ depth: 1 }, () => (origTx as (...a: unknown[]) => unknown).apply(target, args));
            }
            return (origTx as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        if (sqliteGuard && RAW_METHOD_KEYS.has(prop)) {
          return (...args: unknown[]) => {
            if (storage.getStore()) {
              throw new PrismaTransactionClientLeakError(prop);
            }
            const fn = Reflect.get(target, prop, target);
            if (typeof fn !== 'function') throw storageUnavailable();
            return (fn as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        if (retiredGuard && RETIRED_PRISMA_MODEL_SET.has(prop)) {
          return getRetiredDelegateProxy(prop);
        }
        const value = Reflect.get(target, prop, target);
        if (
          sqliteGuard &&
          !prop.startsWith('$') &&
          !prop.startsWith('_') &&
          value !== null &&
          (typeof value === 'object' || typeof value === 'function')
        ) {
          return getDelegateProxy(prop, value as object);
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as PrismaClient;
  }
}
