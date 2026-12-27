import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  adoptDelegatedLockPayload,
  createContentLockPayload,
  isLockRecoverable,
  isRecoveryRecordStale,
  parseContentLockPayload,
  type ContentLockPayload,
} from '@walker/shared/ops';
import { repoRoot as defaultRepoRoot, readApiEnv } from './paths';

export function resolveContentLockPath(repoRoot = defaultRepoRoot): string {
  const fromEnv = process.env.WALKER_CONTENT_LOCK_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const configured = readApiEnv(repoRoot).WALKER_CONTENT_LOCK_PATH?.trim();
  if (configured) return path.resolve(configured);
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

function isRecoveryActiveSync(recoveryFile: string, now: number): boolean {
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
      fs.rmSync(recoveryFile, { force: true });
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

function atomicReplaceSync(lockPath: string, payload: ContentLockPayload): void {
  const temp = `${lockPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2));
    fs.renameSync(temp, lockPath);
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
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
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const recoveryFile = `${lockPath}.recovery`;
  if (isRecoveryActiveSync(recoveryFile, now)) return null;
  try {
    fs.writeFileSync(lockPath, JSON.stringify(payload, null, 2), { flag: 'wx' });
    return { lockId, delegated: false };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }

  const existing = readLockFileSync(lockPath);
  if (existing === 'missing' || existing === 'corrupt' || !isLockRecoverable(existing, now, processAlive)) {
    return null;
  }

  try {
    fs.writeFileSync(recoveryFile, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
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
      return null;
    }
    atomicReplaceSync(lockPath, payload);
    return { lockId, delegated: false };
  } finally {
    try { fs.rmSync(recoveryFile, { force: true }); } catch { /* ignore */ }
  }
}

export function releaseScriptLock(lockPath: string, lockId: string): void {
  try {
    const existing = readLockFileSync(lockPath);
    if (existing === 'corrupt' || (existing !== 'missing' && existing.lockId === lockId)) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    // ignore
  }
}
