import fs from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_WIKI_ASSISTANT } from '../assistant/public-assistant-completion';
import { agentHomeDir, isSafeAgentId, resolveModelHomeDir } from '../runtime/dsh-home-paths';
import { dshSessionDirectory } from '../runtime/dsh-session-resource-path';
import { resolveSessionHome } from '../runtime/harness-launch';
import { FsAssistantEventSpool } from './fs-assistant-event-spool';
import type { LogResourceRecord } from './prisma-log-resource.repository';

@Injectable()
export class FsLogResourceCleaner {
  constructor(
    @Inject(FsAssistantEventSpool) private readonly spool: FsAssistantEventSpool,
  ) {}

  async remove(resource: LogResourceRecord): Promise<void> {
    switch (resource.resourceType) {
      case 'assistant-event-spool':
        await this.spool.remove([resource.resourceKey]);
        return;
      case 'native-session':
        await this.removeNativeSession(resource.resourceKey, resource.agentRevisionId);
        return;
      case 'native-fork':
      case 'trace':
      case 'export':
        // 历史退役类型在旧库迁移期内静默放行，不阻塞墓碑删除
        return;
      default:
        throw new Error('log-resource-file-cleanup-not-supported');
    }
  }

  private async removeNativeSession(sessionId: string, agentRevisionId: string | null): Promise<void> {
    if (!agentRevisionId) throw new Error('native-session-revision-missing');
    const modelHome = resolveModelHomeDir();
    let dshHome: string;
    if (agentRevisionId === DEFAULT_WIKI_ASSISTANT.agentRevisionId) {
      dshHome = resolveSessionHome('public', process.env, modelHome);
    } else {
      if (!isSafeAgentId(agentRevisionId)) return;
      dshHome = agentHomeDir(modelHome, agentRevisionId);
    }
    const sessionRoot = path.join(dshHome, 'sessions');
    const materialsDir = path.join(dshHome, 'materials');
    const target = dshSessionDirectory(dshHome, materialsDir, sessionId);
    await removeDirectoryWithinRoot(sessionRoot, target);
  }
}

async function removeDirectoryWithinRoot(root: string, target: string): Promise<void> {
  const absoluteRoot = path.resolve(root);
  const absoluteTarget = path.resolve(target);
  const relative = path.relative(absoluteRoot, absoluteTarget);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('resource-path-outside-root');
  }

  const rootStat = await lstatIfPresent(absoluteRoot);
  if (!rootStat) return;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('resource-root-not-directory');

  let current = absoluteRoot;
  const parts = relative.split(path.sep);
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const entry = await lstatIfPresent(current);
    if (!entry) return;
    if (entry.isSymbolicLink()) throw new Error('resource-path-symlink');
    if (index < parts.length - 1 && !entry.isDirectory()) throw new Error('resource-path-not-directory');
  }
  await fs.rm(absoluteTarget, { recursive: true, force: true });
}

async function lstatIfPresent(target: string) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    ((error as { code?: string }).code === 'ENOENT' || (error as { code?: string }).code === 'ENOTDIR');
}
