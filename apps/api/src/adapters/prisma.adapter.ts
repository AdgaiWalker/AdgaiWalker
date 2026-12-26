import { Inject, Injectable, OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { storageUnavailable } from '../common/http-error';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';

export function normalizeSqliteClientUrl(url: string): string {
  if (!url.startsWith('file:')) return url;
  if (/(?:[?&])connection_limit=/.test(url)) return url;
  return url.includes('?') ? `${url}&connection_limit=1` : `${url}?connection_limit=1`;
}

@Injectable()
export class PrismaAdapter implements OnModuleInit, OnModuleDestroy {
  private client: PrismaClient | null = null;
  private readonly databaseUrl: string | undefined;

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
    return this.client;
  }

  requireClient(): PrismaClient {
    const client = this.getClient();
    if (!client) throw storageUnavailable();
    return client;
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
}
