export interface JevFastPathConfig {
  enabled: boolean;
  apiKey: string;
  endpoint: string;
  timeoutMs: number;
}

/** 配置端口：用例依赖接口，不直接读 process.env 散落各处 */
export interface AppConfigPort {
  getDatabaseUrl(): string | undefined;
  isAiEnabled(): boolean;
  getJevFastPathConfig?(): JevFastPathConfig;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
