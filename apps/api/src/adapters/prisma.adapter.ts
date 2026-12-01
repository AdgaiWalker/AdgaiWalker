import { Inject, Injectable, OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import type { PrismaPort } from '../ports/prisma.port';

@Injectable()
export class PrismaAdapter implements PrismaPort, OnModuleInit, OnModuleDestroy {
  private client: PrismaClient | null = null;
  private readonly databaseUrl: string | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfigPort) {
    const url = config.getDatabaseUrl();
    this.databaseUrl = url;
    if (url) {
      this.client = new PrismaClient({ datasources: { db: { url } } });
    }
  }

  async onModuleInit(): Promise<void> {
    if (!this.client || !this.databaseUrl?.startsWith('file:')) return;
    try {
      await this.client.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
      await this.client.$executeRawUnsafe('PRAGMA synchronous = NORMAL;');
      await this.client.$executeRawUnsafe('PRAGMA busy_timeout = 5000;');
    } catch {
      // fail-open：单元测试、只读库或 mock 客户端不阻断启动
    }
  }

  getClient(): PrismaClient | null {
    return this.client;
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
