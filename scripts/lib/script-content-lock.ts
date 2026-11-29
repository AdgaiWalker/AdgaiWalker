import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CONTENT_LOCK_DEFAULT_TTL_MS,
  isContentLockExpired,
  parseContentLockPayload,
  type ContentLockPayload,
} from '@walker/shared';
import { repoRoot as defaultRepoRoot } from './paths';

export function resolveContentLockPath(repoRoot = defaultRepoRoot): string {
  const fromEnv = process.env.WALKER_CONTENT_LOCK_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  try {
    const lines = fs.readFileSync(path.join(repoRoot, 'apps/api/.env'), 'utf8').split(/\r?\n/);
    const configured = lines.find((line) => /^\s*WALKER_CONTENT_LOCK_PATH\s*=/.test(line));
    const value = configured?.slice(configured.indexOf('=') + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
    if (value) return path.resolve(value);
  } catch {
    // No API env file in a fresh local checkout; both sides use the same local default.
  }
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

export function tryAcquireScriptLock(lockPath: string): { lockId: string; delegated: boolean } | null {
  const now = Date.now();
  const delegatedId = process.env.WALKER_CONTENT_LOCK_ID?.trim();
  if (delegatedId) {
    try {
      const existing = parseContentLockPayload(JSON.parse(fs.readFileSync(lockPath, 'utf8')));
      if (!existing || existing.lockId !== delegatedId || !existing.owner.startsWith('api:') || !processAlive(existing.pid)) return null;
      const temp = `${lockPath}.${randomUUID()}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({
        ...existing,
        owner: `script:delegated:${process.pid}`,
        pid: process.pid,
        expiresAt: new Date(now + CONTENT_LOCK_DEFAULT_TTL_MS).toISOString(),
      }, null, 2));
      fs.renameSync(temp, lockPath);
      return { lockId: delegatedId, delegated: true };
    } catch {
      return null;
    }
  }
  const lockId = randomUUID();
  const payload: ContentLockPayload = {
    lockId,
    owner: `script:content-publish:${process.pid}`,
    pid: process.pid,
    acquiredAt: new Date(now).toISOString(),
    expiresAt: new Date(now + CONTENT_LOCK_DEFAULT_TTL_MS).toISOString(),
    targetSlug: null,
    manifestHash: null,
  };
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (fs.existsSync(`${lockPath}.recovery`)) return null;
  try {
    fs.writeFileSync(lockPath, JSON.stringify(payload, null, 2), { flag: 'wx' });
    return { lockId, delegated: false };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }

  let existingPayload: ContentLockPayload | null = null;
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    existingPayload = parseContentLockPayload(JSON.parse(raw));
  } catch {
    return null;
  }

  if (!existingPayload || !isContentLockExpired(existingPayload, now) || processAlive(existingPayload.pid)) return null;
  const recoveryFile = `${lockPath}.recovery`;
  try {
    fs.writeFileSync(recoveryFile, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw err;
  }
  try {
    const current = parseContentLockPayload(JSON.parse(fs.readFileSync(lockPath, 'utf8')));
    if (!current || current.lockId !== existingPayload.lockId ||
        !isContentLockExpired(current, Date.now()) || processAlive(current.pid)) return null;
    const temp = `${lockPath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(payload, null, 2));
      fs.renameSync(temp, lockPath);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    return { lockId, delegated: false };
  } finally {
    fs.rmSync(recoveryFile, { force: true });
  }
}

export function releaseScriptLock(lockPath: string, lockId: string): void {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const existing = parseContentLockPayload(JSON.parse(raw));
    if (existing?.lockId === lockId) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    // ignore
  }
}
