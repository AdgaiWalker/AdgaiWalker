/**
 * 从 dsh 主目录读取提供方目录（复用 dsh 原生管理，不自建）。
 *
 * - settings.yaml：提供方接口段（llm-deepseek 等）声明 API 网址、引用名、模型目录；
 *   以及 dsh 自己的 agent-default-model。
 * - credentials.env：**凭据单一真相源**。dsh 0.1.5-rc.3 的 sdk profile 只要 home 里存在
 *   .credentials.yaml 就启动失败，所以凭据值存 credentials.env（见 runtime/dsh-credentials-file.ts）。
 *
 * 只读。凭据值只在内存里出现，不写日志、不进快照。缺文件即 fail-closed。
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { parseModelDirectory, type ModelDirectorySnapshot } from '@walker/shared/assistant';
import { readAllCredentials } from '../runtime/dsh-credentials-file';
import { resolveModelHomeDir } from '../runtime/dsh-home-paths';
import { readSettingsObject } from '../runtime/dsh-settings-file';

// 路径规则统一在 runtime/dsh-home-paths.ts（runtime 与 adapters 共用）；
// 此处重导出，保持既有 import 与测试不变。
export { resolveModelHomeDir } from '../runtime/dsh-home-paths';

@Injectable()
export class FsModelDirectory {
  private readonly home: string;

  constructor(homeDir: string = resolveModelHomeDir()) {
    this.home = homeDir;
  }

  homeDir(): string {
    return this.home;
  }

  private settingsDoc(): Record<string, unknown> {
    return readSettingsObject(path.join(this.home, 'settings.yaml'));
  }

  /**
   * 凭据引用集合 —— 只取键名，绝不取值。
   * 真相源是 credentials.env（与运行时 providerCredential 读的是同一个文件）。
   */
  private credentialRefs(): string[] {
    return Array.from(readAllCredentials(this.home).keys());
  }

  snapshot(): ModelDirectorySnapshot {
    return parseModelDirectory({
      settings: this.settingsDoc(),
      credentialRefs: this.credentialRefs(),
      home: this.home,
    });
  }

  credentialValue(ref: string): string | null {
    const value = readAllCredentials(this.home).get(ref);
    return value && value.length > 0 ? value : null;
  }

  credentialRevision(ref: string): string | null {
    const value = this.credentialValue(ref);
    if (!value) return null;
    return createHash('sha256').update(`${ref}:\n${value}`).digest('hex').slice(0, 16);
  }
}
