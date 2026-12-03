import type { AppConfigPort, JevFastPathConfig } from './config.port';

/** 从环境变量读取配置（可替换实现） */
export class EnvConfigAdapter implements AppConfigPort {
  getDatabaseUrl(): string | undefined {
    // 显式强制不可写（验收用；避免 Prisma 自动加载 .env 干扰）
    if (process.env.STORAGE_UNAVAILABLE === 'true') return undefined;
    const url = process.env.DATABASE_URL?.trim();
    return url && url.length > 0 ? url : undefined;
  }

  isAiEnabled(): boolean {
    return process.env.AI_ENABLED === 'true';
  }

  getJevFastPathConfig(): JevFastPathConfig {
    const parsedTimeout = Number(process.env.WALKER_JEV_TIMEOUT_MS);
    return {
      enabled: process.env.WALKER_JEV_FAST_PATH_ENABLED !== 'false',
      apiKey: process.env.TYPESAFE_API_KEY?.trim() || '',
      endpoint: process.env.WALKER_JEV_ENDPOINT?.trim() || 'https://api.typesafe.ai/v1/systemone',
      timeoutMs: Number.isFinite(parsedTimeout) && parsedTimeout >= 100 ? parsedTimeout : 3500,
    };
  }

  getHost(): string {
    return process.env.HOST?.trim() || '127.0.0.1';
  }

  getPort(): number {
    const port = Number(process.env.PORT ?? 8788);
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : 8788;
  }

  getNodeEnv(): string {
    return process.env.NODE_ENV ?? 'development';
  }
}
