import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findApiEnvPath, loadApiEnvFile, persistApiEnvVar } from './load-api-env';

let root = '';

afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = '';
});

describe('loadApiEnvFile & findApiEnvPath & persistApiEnvVar', () => {
  it('loads unset API environment values without overriding process values', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-api-env-'));
    await fs.writeFile(path.join(root, '.env'), 'DATABASE_URL="file:/tmp/walker.db"\nNODE_ENV=production\n');
    vi.stubEnv('DATABASE_URL', 'file:/already-set.db');
    vi.stubEnv('NODE_ENV', 'test');

    loadApiEnvFile(root);

    expect(process.env.DATABASE_URL).toBe('file:/already-set.db');
    expect(process.env.NODE_ENV).toBe('test');
  });

  it('finds explicit customRoot .env or falls back when missing', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-env-test-'));
    const envFile = path.join(root, '.env');
    await fs.writeFile(envFile, 'TEST=1\n');
    expect(findApiEnvPath(root)).toBe(envFile);
    expect(findApiEnvPath('/non/existent/path')).toBeTruthy();
  });

  it('updates or appends .env keys atomically and rejects newline injection', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-env-persist-'));
    const envFile = path.join(root, '.env');
    await fs.writeFile(envFile, 'WALKER_ADMIN_TOKEN=old-secret\nOTHER=1\n');
    vi.stubEnv('WALKER_ADMIN_TOKEN', 'old-secret');

    persistApiEnvVar('WALKER_ADMIN_TOKEN', 'new-secret', root);
    persistApiEnvVar('WALKER_GUEST_INTAKE_QUOTA', '25', root);

    const written = await fs.readFile(envFile, 'utf8');
    expect(written).toContain('WALKER_ADMIN_TOKEN=new-secret');
    expect(written).toContain('WALKER_GUEST_INTAKE_QUOTA=25');
    expect(process.env.WALKER_ADMIN_TOKEN).toBe('new-secret');
    expect(() => persistApiEnvVar('WALKER_ADMIN_TOKEN', 'bad\nEVIL=1', root)).toThrow(/control characters/);
    expect(() => persistApiEnvVar('WALKER_ADMIN_TOKEN', 'bad\rEVIL=1', root)).toThrow(/control characters/);
  });
});
