/**
 * Goodloop 发布过程态文件存储（零 Prisma 迁移，严格遵守 27 条冻结迁移红线）。
 * 仅用于记录「发布中 / 待核对 / 已上线 / 未生效可重试」状态，落盘于 WALKER_DATA_DIR/goodloop-sync-state.json。
 * 哪篇文章在 Goodloop 哪个格子仍以 deepseek-bot-guide/content/goodloop-tree.json 为唯一真相源。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  isGoodloopActionKind,
  isGoodloopInProgressState,
  isGoodloopPublishState,
  type GoodloopPublishRecord,
} from '@walker/shared/goodloop';
import { atomicWriteFile, createKeyedLock } from '../common/fs-atomic';

const STORE_LOCK_KEY = 'goodloop-sync-state';

function defaultStateFilePath(): string {
  const dataDir = process.env.WALKER_DATA_DIR?.trim();
  const baseDir = dataDir && dataDir.length > 0 ? dataDir : path.resolve(process.cwd(), 'var');
  return path.join(baseDir, 'goodloop-sync-state.json');
}

function isStoredRecord(value: unknown): value is GoodloopPublishRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.doc === 'string' &&
    record.doc.length > 0 &&
    (record.slug === null || typeof record.slug === 'string') &&
    isGoodloopActionKind(record.action) &&
    isGoodloopPublishState(record.state) &&
    typeof record.idempotencyKey === 'string' &&
    typeof record.url === 'string' &&
    typeof record.updatedAt === 'string'
  );
}

@Injectable()
export class GoodloopSyncStore {
  private readonly withLock = createKeyedLock();
  private readonly explicitPath?: string;

  constructor(stateFilePath?: string) {
    this.explicitPath = stateFilePath;
  }

  getStateFilePath(): string {
    return this.explicitPath ?? defaultStateFilePath();
  }

  private async readMapUnsafe(): Promise<Record<string, GoodloopPublishRecord>> {
    const filePath = this.getStateFilePath();
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, GoodloopPublishRecord> = {};
    for (const [doc, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isStoredRecord(value)) {
        out[doc] = value;
      }
    }
    return out;
  }

  private async writeMapUnsafe(records: Record<string, GoodloopPublishRecord>): Promise<void> {
    const filePath = this.getStateFilePath();
    const serialized = `${JSON.stringify(records, null, 2)}\n`;
    await atomicWriteFile(filePath, serialized, { mkdir: true, mode: 0o600 });
  }

  async readAll(): Promise<Record<string, GoodloopPublishRecord>> {
    return this.withLock(STORE_LOCK_KEY, () => this.readMapUnsafe());
  }

  async get(doc: string): Promise<GoodloopPublishRecord | null> {
    const all = await this.readAll();
    return all[doc] ?? null;
  }

  async upsert(record: GoodloopPublishRecord): Promise<GoodloopPublishRecord> {
    return this.withLock(STORE_LOCK_KEY, async () => {
      const all = await this.readMapUnsafe();
      all[record.doc] = record;
      await this.writeMapUnsafe(all);
      return record;
    });
  }

  async update(
    doc: string,
    updater: (existing: GoodloopPublishRecord | null) => GoodloopPublishRecord,
  ): Promise<GoodloopPublishRecord> {
    return this.withLock(STORE_LOCK_KEY, async () => {
      const all = await this.readMapUnsafe();
      const next = updater(all[doc] ?? null);
      all[doc] = next;
      await this.writeMapUnsafe(all);
      return next;
    });
  }

  async listInProgress(): Promise<GoodloopPublishRecord[]> {
    const all = await this.readAll();
    return Object.values(all).filter((record) => isGoodloopInProgressState(record.state));
  }
}
