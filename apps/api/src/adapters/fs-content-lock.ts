import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  adoptDelegatedLockPayload,
  CONTENT_LOCK_DEFAULT_TTL_MS,
  createContentLockPayload,
  isContentLockExpired,
  isLockRecoverable,
  isRecoveryRecordStale,
  parseContentLockPayload,
  type ContentLockPayload,
} from '@walker/shared/ops';
import { atomicWriteFileSync } from '../common/fs-atomic';

export interface ContentLockRecord {
  payload: ContentLockPayload;
  lockFile: string;
}

export type ContentLockOutcome<T> =
  | { acquired: true; value: T }
  | { acquired: false; reason: 'already-locked' | 'acquire-failed' };

function resolveDefaultRepoRoot(): string {
  let current = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const cwd = process.cwd();
  const normalized = cwd.split(path.sep).join('/');
  if (normalized === 'apps/api' || normalized.endsWith('/apps/api')) {
    return path.resolve(cwd, '../..');
  }
  return cwd;
}

function readEnvLockPath(repoRoot: string): string | null {
  const envFile = path.join(repoRoot, 'apps/api/.env');
  if (!fs.existsSync(envFile)) return null;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() !== 'WALKER_CONTENT_LOCK_PATH') continue;
    const val = trimmed.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2').trim();
    return val ? path.resolve(val) : null;
  }
  return null;
}

export function resolveContentLockPath(repoRoot = resolveDefaultRepoRoot()): string {
  const fromEnv = process.env.WALKER_CONTENT_LOCK_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const configured = readEnvLockPath(repoRoot);
  if (configured) return configured;
  return path.join(repoRoot, 'apps/api/data/content-publish.lock');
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

function readLockFileSync(lockPath: string): 'missing' | 'corrupt' | ContentLockPayload {
  let raw: string;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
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

function isRecoveryActiveSync(recoveryFile: string, now = Date.now()): boolean {
  let raw: string;
  try {
    raw = fs.readFileSync(recoveryFile, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (isRecoveryRecordStale(parsed, now, processAlive)) {
      try { fs.rmSync(recoveryFile, { force: true }); } catch { /* ignore */ }
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

function atomicReplaceSync(lockPath: string, payload: ContentLockPayload): void {
  atomicWriteFileSync(lockPath, JSON.stringify(payload, null, 2));
}

function tryAcquireWithRecoverySync(lockPath: string, payload: ContentLockPayload, now: number): boolean {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const recoveryFile = `${lockPath}.recovery`;
  if (isRecoveryActiveSync(recoveryFile, now)) return false;

  try {
    fs.writeFileSync(lockPath, JSON.stringify(payload, null, 2), { flag: 'wx' });
    return true;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }

  // 锁文件已存在：检查是否超时或持有者进程崩溃 (可核验恢复机制)
  const existing = readLockFileSync(lockPath);
  if (existing === 'missing' || existing === 'corrupt' || !isLockRecoverable(existing, now, processAlive)) {
    return false;
  }

  // 一次只允许一个恢复者复检并替换旧锁；直接并发 rename 会让两方都误以为拿到锁。
  try {
    fs.writeFileSync(recoveryFile, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  try {
    const current = readLockFileSync(lockPath);
    if (
      current === 'missing' ||
      current === 'corrupt' ||
      current.lockId !== existing.lockId ||
      !isLockRecoverable(current, Date.now(), processAlive)
    ) {
      return false;
    }
    atomicReplaceSync(lockPath, payload);
    return true;
  } finally {
    try { fs.rmSync(recoveryFile, { force: true }); } catch { /* ignore */ }
  }
}

function releaseLockFileSync(lockPath: string, lockId: string): boolean {
  const existing = readLockFileSync(lockPath);
  if (existing === 'missing') return true;
  if (existing === 'corrupt' || existing.lockId === lockId) {
    fs.rmSync(lockPath, { force: true });
    return true;
  }
  return false;
}

export class FsContentLock {
  private readonly lockFile: string;

  constructor(lockFilePath?: string) {
    this.lockFile = path.resolve(lockFilePath ?? resolveContentLockPath());
  }

  private get recoveryFile(): string {
    return `${this.lockFile}.recovery`;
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
    return tryAcquireWithRecoverySync(this.lockFile, payload, now)
      ? { payload, lockFile: this.lockFile }
      : null;
  }

  async release(lockId: string): Promise<boolean> {
    return releaseLockFileSync(this.lockFile, lockId);
  }

  async inspect(): Promise<ContentLockRecord | null> {
    const existing = readLockFileSync(this.lockFile);
    if (existing === 'missing' || existing === 'corrupt') return null;
    return { payload: existing, lockFile: this.lockFile };
  }

  async isHeldByOther(heldLockId?: string): Promise<boolean> {
    if (!heldLockId) return this.isLocked();
    if (isRecoveryActiveSync(this.recoveryFile)) return true;
    const existing = readLockFileSync(this.lockFile);
    if (existing === 'missing' || existing === 'corrupt') return true;
    return existing.lockId !== heldLockId;
  }

  async isLocked(): Promise<boolean> {
    if (isRecoveryActiveSync(this.recoveryFile)) return true;
    const existing = readLockFileSync(this.lockFile);
    if (existing === 'missing') return false;
    if (existing === 'corrupt') return true;
    return processAlive(existing.pid) || !isContentLockExpired(existing);
  }
}

export function tryAcquireScriptLock(lockPath: string): { lockId: string; delegated: boolean } | null {
  const now = Date.now();
  const delegatedId = process.env.WALKER_CONTENT_LOCK_ID?.trim();
  if (delegatedId) {
    try {
      const existing = readLockFileSync(lockPath);
      if (
        existing === 'missing' ||
        existing === 'corrupt' ||
        existing.lockId !== delegatedId ||
        !existing.owner.startsWith('api:') ||
        !processAlive(existing.pid)
      ) {
        return null;
      }
      atomicReplaceSync(lockPath, adoptDelegatedLockPayload(existing, process.pid, now));
      return { lockId: delegatedId, delegated: true };
    } catch {
      return null;
    }
  }
  const lockId = randomUUID();
  const payload = createContentLockPayload({
    lockId,
    owner: `script:content-publish:${process.pid}`,
    pid: process.pid,
    now,
  });
  return tryAcquireWithRecoverySync(lockPath, payload, now) ? { lockId, delegated: false } : null;
}

export function releaseScriptLock(lockPath: string, lockId: string): void {
  try {
    releaseLockFileSync(lockPath, lockId);
  } catch {
    // ignore
  }
}

/**
 * 统一封装全工作区内容锁的检查、获取与 finally 安全释放。
 * 当未配置锁端口时直接执行操作（便于无锁单测/环境透传）。
 */
export async function runWithContentLock<T>(
  lock: FsContentLock | undefined,
  acquireOpts: Parameters<FsContentLock['tryAcquire']>[0],
  fn: (record: ContentLockRecord | null) => Promise<T>,
  opts?: { checkIsLockedFirst?: boolean },
): Promise<ContentLockOutcome<T>> {
  if (!lock) {
    return { acquired: true, value: await fn(null) };
  }
  if (opts?.checkIsLockedFirst && (await lock.isLocked())) {
    return { acquired: false, reason: 'already-locked' };
  }
  const record = await lock.tryAcquire(acquireOpts);
  if (!record) {
    return { acquired: false, reason: 'acquire-failed' };
  }
  try {
    return { acquired: true, value: await fn(record) };
  } finally {
    await lock.release(record.payload.lockId).catch(() => undefined);
  }
}
