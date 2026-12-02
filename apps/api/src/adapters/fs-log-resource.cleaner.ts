import fs from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { agentHomeDir } from '@walker/shared';
import { resolveModelHomeDir } from '../runtime/dsh-home-paths';
import { dshSessionDirectory } from '../runtime/dsh-session-resource-path';
import { FsAssistantEventSpool } from './fs-assistant-event-spool';
import type { LogResourceRecord } from './prisma-log-resource.repository';
import { PrismaAdapter } from './prisma.adapter';

const LEGACY_RUN_ID_RE = /^run_[A-Za-z0-9_-]+$/;
const LEGACY_EXPORT_ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;

@Injectable()
export class FsLogResourceCleaner {
  constructor(
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Inject(FsAssistantEventSpool) private readonly spool: FsAssistantEventSpool,
  ) {}

  async remove(resource: LogResourceRecord): Promise<void> {
    switch (resource.resourceType) {
      case 'assistant-event-spool':
        await this.spool.remove([resource.resourceKey]);
        return;
      case 'trace':
        await this.removeLegacyTraceFile(resource.resourceKey);
        return;
      case 'native-session':
      case 'native-fork':
        await this.removeNativeSession(resource.resourceKey, resource.agentRevisionId);
        return;
      case 'export':
        await this.removeLegacyExportFiles(resource.parentKey);
        return;
      default:
        throw new Error('log-resource-file-cleanup-not-supported');
    }
  }

  private async removeLegacyTraceFile(runId: string): Promise<void> {
    if (!LEGACY_RUN_ID_RE.test(runId)) return;
    const fromEnv = process.env.WALKER_RUNS_DIR?.trim();
    const runsDir = fromEnv ? path.resolve(fromEnv) : path.resolve(process.cwd(), 'data/runs');
    await fs.rm(path.join(runsDir, runId, 'trace.jsonl'), { force: true }).catch(() => undefined);
    await fs.rmdir(path.join(runsDir, runId)).catch(() => undefined);
  }

  private async removeLegacyExportFiles(jobId: string | null): Promise<void> {
    if (!jobId || !LEGACY_EXPORT_ID_RE.test(jobId)) return;
    const exportRoot = process.env.WALKER_EXPORT_DIR?.trim()
      ? path.resolve(process.env.WALKER_EXPORT_DIR.trim())
      : path.resolve('data/exports');
    await Promise.all([
      fs.rm(path.join(exportRoot, `${jobId}.csv`), { force: true }).catch(() => undefined),
      fs.rm(path.join(exportRoot, `${jobId}.json`), { force: true }).catch(() => undefined),
    ]);
  }

  private async removeNativeSession(sessionId: string, agentRevisionId: string | null): Promise<void> {
    if (!agentRevisionId) throw new Error('native-session-revision-missing');
    const client = this.prisma.requireClient();
    const revision = await client.agentRevision.findUnique({ where: { id: agentRevisionId }, select: { agentId: true } });
    if (!revision) throw new Error('native-session-revision-not-found');
    const agentHome = agentHomeDir(resolveModelHomeDir(), revision.agentId);
    const sessionRoot = path.join(agentHome, 'sessions');
    const materialsDir = path.join(agentHome, 'materials');
    const target = dshSessionDirectory(agentHome, materialsDir, sessionId);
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
