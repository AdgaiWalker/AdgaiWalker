import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_WIKI_ASSISTANT } from '../assistant/public-assistant-completion';
import { dshSessionDirectory } from '../runtime/dsh-session-resource-path';
import { resolveSessionHome } from '../runtime/harness-launch';
import type { FsAssistantEventSpool } from './fs-assistant-event-spool';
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
  const spool = { remove: vi.fn(async () => {}) } as unknown as FsAssistantEventSpool;
  return { cleaner: new FsLogResourceCleaner(spool), spool };
}

describe('FsLogResourceCleaner', () => {
  it('清理默认站内助手（default-wiki-assistant）的公用会话目录，不查询退役的 agentRevision 表', async () => {
    const root = await tempRoot();
    const home = resolveSessionHome('public', process.env, root);
    const target = dshSessionDirectory(home, path.join(home, 'materials'), 'session-a');
    const sibling = dshSessionDirectory(home, path.join(home, 'materials'), 'session-b');
    await fs.mkdir(target, { recursive: true });
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(target, 'session.jsonl.zstd'), 'body copy');
    await fs.writeFile(path.join(sibling, 'session.jsonl.zstd'), 'other conversation');
    const { cleaner } = makeCleaner();

    await cleaner.remove({
      id: 'native-resource',
      conversationId: 'conversation-1',
      resourceType: 'native-session',
      resourceKey: 'session-a',
      agentRevisionId: DEFAULT_WIKI_ASSISTANT.agentRevisionId,
      parentKey: null,
      resourceCreatedAt: new Date(),
      registeredAt: new Date(),
    });

    await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(sibling, 'session.jsonl.zstd'))).resolves.toBeTruthy();
  });

  it('兼容历史独立 agent home 会话目录并在存在时安全清理', async () => {
    const root = await tempRoot();
    const home = path.join(root, 'agents', 'agent-1');
    const target = dshSessionDirectory(home, path.join(home, 'materials'), 'session-legacy');
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, 'session.jsonl.zstd'), 'legacy copy');
    const { cleaner } = makeCleaner();

    await cleaner.remove({
      id: 'native-legacy',
      conversationId: 'conversation-1',
      resourceType: 'native-session',
      resourceKey: 'session-legacy',
      agentRevisionId: 'agent-1',
      parentKey: null,
      resourceCreatedAt: new Date(),
      registeredAt: new Date(),
    });

    await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to follow a symlink out of the controlled DSH session root', async () => {
    const root = await tempRoot();
    const home = resolveSessionHome('public', process.env, root);
    const outside = path.join(root, 'outside');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'session.jsonl.zstd'), 'other data');
    const project = dshSessionDirectory(home, path.join(home, 'materials'), 'session-a');
    const projectRoot = path.dirname(project);
    await fs.mkdir(path.dirname(projectRoot), { recursive: true });
    await fs.symlink(outside, projectRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const { cleaner } = makeCleaner();

    await expect(cleaner.remove({
      id: 'native-resource',
      conversationId: 'conversation-1',
      resourceType: 'native-session',
      resourceKey: 'session-a',
      agentRevisionId: DEFAULT_WIKI_ASSISTANT.agentRevisionId,
      parentKey: null,
      resourceCreatedAt: new Date(),
      registeredAt: new Date(),
    })).rejects.toThrow('resource-path-symlink');
    await expect(fs.stat(path.join(outside, 'session.jsonl.zstd'))).resolves.toBeTruthy();
  });

  it('对已退役类型（trace/export/native-fork）静默放行，不阻塞旧库墓碑清理', async () => {
    const { cleaner } = makeCleaner();
    for (const resourceType of ['trace', 'export', 'native-fork'] as const) {
      await expect(cleaner.remove({
        id: `res-${resourceType}`,
        conversationId: 'conversation-1',
        resourceType,
        resourceKey: 'legacy-key',
        agentRevisionId: null,
        parentKey: null,
        resourceCreatedAt: new Date(),
        registeredAt: new Date(),
      })).resolves.toBeUndefined();
    }
  });
});
