import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { PrismaClient } from '@prisma/client';
import type { PrismaAdapter } from '../adapters/prisma.adapter';
import { storageUnavailable } from '../common/http-error';
import type { AppConfigPort } from '../config/config.port';
import { ConfigModule } from '../config/config.module';

export function stubConfig(overrides: {
  databaseUrl?: string | undefined;
  aiEnabled?: boolean;
} = {}): AppConfigPort {
  return {
    getDatabaseUrl: () => ('databaseUrl' in overrides ? overrides.databaseUrl : 'file:./prisma/test.db'),
    isAiEnabled: () => overrides.aiEnabled ?? false,
  };
}
import { KernelModule } from '../kernel.module';

export function stubPrisma(
  client: unknown = null,
  options: { writable?: boolean; pingOk?: boolean } = {},
): PrismaAdapter {
  const writable = options.writable ?? client !== null;
  const pingOk = options.pingOk ?? writable;
  return {
    getClient: () => (client as PrismaClient | null),
    requireClient: () => {
      if (!client) throw storageUnavailable();
      return client as PrismaClient;
    },
    isWritable: () => writable,
    ping: async () => pingOk,
  } as unknown as PrismaAdapter;
}

export async function createTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeTempDirs(dirs: ReadonlyArray<string | undefined | null>): Promise<void> {
  await Promise.all(
    dirs.filter((d): d is string => Boolean(d)).map((d) => fs.rm(d, { recursive: true, force: true })),
  );
}

export function applyEnvOverrides(vars: Record<string, string | undefined>): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

export async function bootKernelTestContext(options: {
  imports?: any[];
  overrides?: Array<[any, any]>;
  http?: boolean;
} = {}): Promise<{
  moduleRef: TestingModule;
  app: INestApplication | null;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  let builder = Test.createTestingModule({
    imports: options.imports ?? [ConfigModule, KernelModule],
  });
  for (const [token, value] of options.overrides ?? []) {
    builder = builder.overrideProvider(token).useValue(value);
  }
  const moduleRef = await builder.compile();
  let app: INestApplication | null = null;
  let baseUrl = '';
  if (options.http) {
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  } else {
    await moduleRef.init();
  }
  return {
    moduleRef,
    app,
    baseUrl,
    close: async () => {
      if (app) await app.close();
      else await moduleRef.close();
    },
  };
}
