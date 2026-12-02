import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubPrisma } from '../test-support/kernel-test-harness';
import type { FsAssistantEventSpool } from './fs-assistant-event-spool';
import { dshSessionDirectory } from '../runtime/dsh-session-resource-path';
import { FsLogResourceCleaner } from './fs-log-resource.cleaner';

const roots: string[] = [];

async function tempRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-log-cleaner-'));
  roots.push(root);
  vi.stubEnv('WALKER_MODEL_HOME', root);
  return root;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

function makeCleaner() {
  const prisma = stubPrisma({ agentRevision: { findUnique: vi.fn(async () => ({ agentId: 'agent-1' })) } });
  const spool = { remove: vi.fn(async () => {}) } as unknown as FsAssistantEventSpool;
  return { cleaner: new FsLogResourceCleaner(prisma, spool), spool };
}

describe('FsLogResourceCleaner', () => {
  it('removes only the session-owned directory derived from the Agent home and session ID', async () => {
    const root = await tempRoot();
    const home = path.join(root, 'agents', 'agent-1');
    const target = dshSessionDirectory(home, path.join(home, 'materials'), 'session-a');
    const sibling = dshSessionDirectory(home, path.join(home, 'materials'), 'session-b');
    await fs.mkdir(target, { recursive: true });
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(target, 'session.jsonl.zstd'), 'body copy');
    await fs.writeFile(path.join(sibling, 'session.jsonl.zstd'), 'other conversation');
    const { cleaner } = makeCleaner();

    await cleaner.remove({
      id: 'native-resource', conversationId: 'conversation-1', resourceType: 'native-session',
      resourceKey: 'session-a', agentRevisionId: 'revision-1', parentKey: null, resourceCreatedAt: new Date(), registeredAt: new Date(),
    });

    await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(sibling, 'session.jsonl.zstd'))).resolves.toBeTruthy();
  });

  it('refuses to follow a symlink out of the controlled DSH session root', async () => {
    const root = await tempRoot();
    const home = path.join(root, 'agents', 'agent-1');
    const outside = path.join(root, 'outside');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'session.jsonl.zstd'), 'other data');
    const project = dshSessionDirectory(home, path.join(home, 'materials'), 'session-a');
    const projectRoot = path.dirname(project);
    await fs.mkdir(path.dirname(projectRoot), { recursive: true });
    await fs.symlink(outside, projectRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const { cleaner } = makeCleaner();

    await expect(cleaner.remove({
      id: 'native-resource', conversationId: 'conversation-1', resourceType: 'native-session',
      resourceKey: 'session-a', agentRevisionId: 'revision-1', parentKey: null, resourceCreatedAt: new Date(), registeredAt: new Date(),
    })).rejects.toThrow('resource-path-symlink');
    await expect(fs.stat(path.join(outside, 'session.jsonl.zstd'))).resolves.toBeTruthy();
  });

  it('handles legacy trace and export rows safely without throwing unsupported error', async () => {
    const root = await tempRoot();
    const runsDir = path.join(root, 'runs');
    const exportsDir = path.join(root, 'exports');
    vi.stubEnv('WALKER_RUNS_DIR', runsDir);
    vi.stubEnv('WALKER_EXPORT_DIR', exportsDir);
    await fs.mkdir(path.join(runsDir, 'run_legacy_1'), { recursive: true });
    await fs.writeFile(path.join(runsDir, 'run_legacy_1', 'trace.jsonl'), '{}');
    await fs.mkdir(exportsDir, { recursive: true });
    await fs.writeFile(path.join(exportsDir, 'job-legacy.json'), '{}');

    const { cleaner } = makeCleaner();
    await expect(cleaner.remove({
      id: 'trace-resource', conversationId: 'conversation-1', resourceType: 'trace',
      resourceKey: 'run_legacy_1', agentRevisionId: null, parentKey: null,
      resourceCreatedAt: new Date(), registeredAt: new Date(),
    })).resolves.toBeUndefined();
    await expect(cleaner.remove({
      id: 'export-resource', conversationId: 'conversation-1', resourceType: 'export',
      resourceKey: 'job-legacy/conversation-1', agentRevisionId: null, parentKey: null,
      resourceCreatedAt: new Date(), registeredAt: new Date(),
    })).resolves.toBeUndefined();
    await expect(cleaner.remove({
      id: 'export-resource-2', conversationId: 'conversation-1', resourceType: 'export',
      resourceKey: 'job-legacy/conversation-1', agentRevisionId: null, parentKey: 'job-legacy',
      resourceCreatedAt: new Date(), registeredAt: new Date(),
    })).resolves.toBeUndefined();

    await expect(fs.stat(path.join(runsDir, 'run_legacy_1', 'trace.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(exportsDir, 'job-legacy.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
