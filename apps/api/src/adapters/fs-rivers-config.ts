/**
 * 已连接大河列表服务端持久化：`<AdgaiWalker DSH_HOME>/connected-rivers.json`（0600，零 SQLite 迁移）。
 * 未配置时默认返回 Goodloop 独立 Studio 控制面配置。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  GOODLOOP_RIVER_ID,
  GOODLOOP_RIVER_ORIGIN,
  type ConnectedRiverConfig,
} from '@walker/shared/goodloop';
import { atomicWriteFileSync } from '../common/fs-atomic';
import { resolveModelHomeDir } from '../runtime/dsh-home-paths';

export const DEFAULT_GOODLOOP_RIVER_CONFIG: ConnectedRiverConfig = {
  id: GOODLOOP_RIVER_ID,
  name: 'Goodloop',
  origin: GOODLOOP_RIVER_ORIGIN,
  studioOrigin: 'https://studio.goodloop.si',
  embedUrl: 'https://studio.goodloop.si/embed',
  mode: 'studio',
};

function isValidRiverEntry(value: unknown): value is ConnectedRiverConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.trim().length > 0 &&
    typeof r.name === 'string' &&
    r.name.trim().length > 0 &&
    typeof r.origin === 'string' &&
    r.origin.trim().length > 0 &&
    typeof r.studioOrigin === 'string' &&
    r.studioOrigin.trim().length > 0 &&
    typeof r.embedUrl === 'string' &&
    r.embedUrl.trim().length > 0 &&
    (r.mode === 'studio' || r.mode === 'legacy')
  );
}

@Injectable()
export class FsRiversConfig {
  private readonly root: string;

  constructor(homeDir: string = resolveModelHomeDir()) {
    this.root = homeDir;
  }

  location(): string {
    return path.join(this.root, 'connected-rivers.json');
  }

  read(): ConnectedRiverConfig[] {
    const file = this.location();
    if (!fs.existsSync(file)) return [DEFAULT_GOODLOOP_RIVER_CONFIG];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return [DEFAULT_GOODLOOP_RIVER_CONFIG];
      const valid = parsed.filter(isValidRiverEntry);
      if (valid.length === 0) return [DEFAULT_GOODLOOP_RIVER_CONFIG];
      if (!valid.some((r) => r.id === GOODLOOP_RIVER_ID)) {
        return [DEFAULT_GOODLOOP_RIVER_CONFIG, ...valid];
      }
      return valid;
    } catch {
      return [DEFAULT_GOODLOOP_RIVER_CONFIG];
    }
  }

  write(rivers: ConnectedRiverConfig[]): ConnectedRiverConfig[] {
    const normalized = rivers.some((r) => r.id === GOODLOOP_RIVER_ID)
      ? rivers
      : [DEFAULT_GOODLOOP_RIVER_CONFIG, ...rivers];
    atomicWriteFileSync(
      this.location(),
      `${JSON.stringify(normalized, null, 2)}\n`,
      { mode: 0o600, mkdir: true },
    );
    return normalized;
  }
}
