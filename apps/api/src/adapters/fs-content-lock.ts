import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  CONTENT_LOCK_DEFAULT_TTL_MS,
  createContentLockPayload,
  isContentLockExpired,
  isLockRecoverable,
  isRecoveryRecordStale,
  parseContentLockPayload,
  type ContentLockPayload,
} from '@walker/shared/ops';
import { atomicWriteFile } from '../common/fs-atomic';

export interface ContentLockRecord {
  payload: ContentLockPayload;
  lockFile: string;
}

function resolveDefaultLockPath(): string {
  const fromEnv = process.env.WALKER_CONTENT_LOCK_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const cwd = process.cwd();
  const normalized = cwd.split(path.sep).join('/');
  if (normalized === 'apps/api' || normalized.endsWith('/apps/api')) {
    return path.resolve(cwd, 'data/content-publish.lock');
  }
  return path.resolve(cwd, 'apps/api/data/content-publish.lock');
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

@Injectable()
export class FsContentLock {
  private readonly lockFile: string;

  constructor(lockFilePath?: string) {
    this.lockFile = path.resolve(lockFilePath ?? resolveDefaultLockPath());
  }

  private get recoveryFile(): string {
    return `${this.lockFile}.recovery`;
  }

  private async readLockFile(): Promise<'missing' | 'corrupt' | ContentLockPayload> {
    let raw: string;
    try {
      raw = await fs.readFile(this.lockFile, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      throw err;
    }
    try {
      return parseContentLockPayload(JSON.parse(raw)) ?? 'corrupt';
    } catch {
      return 'corrupt';
    }
  }

  private async isRecoveryActive(now = Date.now()): Promise<boolean> {
    let raw: string;
    try {
      raw = await fs.readFile(this.recoveryFile, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isRecoveryRecordStale(parsed, now, processAlive)) {
        await fs.rm(this.recoveryFile, { force: true }).catch(() => {});
        return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  async tryAcquire(input: {
    owner: string;
    targetSlug?: string;
    manifestHash?: string;
    ttlMs?: number;
  }): Promise<ContentLockRecord | null> {
    const now = Date.now();
    const payload = createContentLockPayload({
      lockId: randomUUID(),
      owner: input.owner,
      pid: process.pid,
      now,
      ttlMs: input.ttlMs ?? CONTENT_LOCK_DEFAULT_TTL_MS,
      targetSlug: input.targetSlug,
      manifestHash: input.manifestHash,
    });

    await fs.mkdir(path.dirname(this.lockFile), { recursive: true });
    if (await this.isRecoveryActive(now)) return null;

    try {
      await fs.writeFile(this.lockFile, JSON.stringify(payload, null, 2), { flag: 'wx' });
      return { payload, lockFile: this.lockFile };
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }

    // 锁文件已存在：检查是否超时或持有者进程崩溃 (可核验恢复机制)
    const existing = await this.readLockFile();
    if (existing === 'missing' || existing === 'corrupt' || !isLockRecoverable(existing, now, processAlive)) {
      return null;
    }

    // 一次只允许一个恢复者复检并替换旧锁；直接并发 rename 会让两方都误以为拿到锁。
    try {
      await fs.writeFile(this.recoveryFile, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
      throw err;
    }
    try {
      const current = await this.readLockFile();
      if (
        current === 'missing' ||
        current === 'corrupt' ||
        current.lockId !== existing.lockId ||
        !isLockRecoverable(current, Date.now(), processAlive)
      ) {
        return null;
      }
      await atomicWriteFile(this.lockFile, JSON.stringify(payload, null, 2), { sync: false });
      return { payload, lockFile: this.lockFile };
    } finally {
      await fs.rm(this.recoveryFile, { force: true }).catch(() => {});
    }
  }

  async release(lockId: string): Promise<boolean> {
    const existing = await this.readLockFile();
    if (existing === 'missing') return true;
    if (existing === 'corrupt') {
      await fs.rm(this.lockFile, { force: true });
      return true;
    }
    if (existing.lockId === lockId) {
      await fs.rm(this.lockFile, { force: true });
      return true;
    }
    return false;
  }

  async inspect(): Promise<ContentLockRecord | null> {
    const existing = await this.readLockFile();
    if (existing === 'missing' || existing === 'corrupt') return null;
    return { payload: existing, lockFile: this.lockFile };
  }

  async isHeldByOther(heldLockId?: string): Promise<boolean> {
    if (!heldLockId) return this.isLocked();
    if (await this.isRecoveryActive()) return true;
    const existing = await this.readLockFile();
    if (existing === 'missing' || existing === 'corrupt') return true;
    return existing.lockId !== heldLockId;
  }

  async isLocked(): Promise<boolean> {
    if (await this.isRecoveryActive()) return true;
    const existing = await this.readLockFile();
    if (existing === 'missing') return false;
    if (existing === 'corrupt') return true;
    return processAlive(existing.pid) || !isContentLockExpired(existing);
  }
}
