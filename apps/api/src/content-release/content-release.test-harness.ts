import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import type { PrismaClient } from '@prisma/client';
import { AppModule } from '../app.module';
import { contentApprovalHash } from '../adapters/content-approval.persistence';
import {
  GitPlumbingContentReleaseRunner,
  type ReleaseProcessResult,
  type RunReleaseOptions,
} from '../adapters/git-plumbing-content-release.runner';
import {
  HttpWebsiteDeploymentVerifier,
  type VerifyWebsiteDeploymentInput,
  type VerifyWebsiteDeploymentResult,
} from '../adapters/http-website-deployment-verifier';
import { NodeGitStatusRepository, type WorkspaceGitStatus } from '../adapters/node-git-status.repository';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { PrismaContentReleaseRepository } from '../adapters/prisma-content-release.repository';
import { CONTENT_CHANGE_REPOSITORY, type ContentChangeRepositoryPort } from '../ports/content-change.repository';
import { applyEnvOverrides, bootKernelTestContext, createTempDir, removeTempDirs } from '../test-support/kernel-test-harness';
import { ContentReleaseService } from './content-release.service';

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export function buildTestPostRaw(options: {
  title?: string;
  summary?: string;
  body?: string;
  updated?: string;
  extraFrontmatter?: string;
} = {}): string {
  const extra = options.extraFrontmatter ? `\n${options.extraFrontmatter.trim()}` : '';
  return `---
title: ${options.title ?? '发布测试文章'}
type: knowledge
visibility: public
form: article
domain: product
intent: share
valueMode: utility
aiUsePolicy:
  level: AI-2
  readable: true
  citable: true
updated: '${options.updated ?? '2026-09-25'}'
summary: ${options.summary ?? '发布测试摘要'}${extra}
---
${options.body ?? '# 测试正文\n'}
`;
}

export class FakeWebsiteVerifier {
  calls: Array<{ url: string; expected: VerifyWebsiteDeploymentInput }> = [];
  result: VerifyWebsiteDeploymentResult = { ok: true };
  async verify(url: string, expected: VerifyWebsiteDeploymentInput): Promise<VerifyWebsiteDeploymentResult> {
    this.calls.push({ url, expected });
    return this.result;
  }
}

export class StubReleaseRunner {
  calls = 0;
  lastOptions?: RunReleaseOptions;
  mode: 'immediate' | 'controllable' = 'immediate';
  immediateResult: ReleaseProcessResult = {
    exitCode: 0, timedOut: false, exitProof: 'exited', stdout: '{"tail":["ok"]}', stderr: '',
  };
  terminatedPids: number[] = [];
  private pendingResult?: ReleaseProcessResult;
  private resolvers: Array<(res: ReleaseProcessResult) => void> = [];

  async runRelease(options?: RunReleaseOptions): Promise<ReleaseProcessResult> {
    this.calls += 1;
    this.lastOptions = options;
    if (this.mode === 'immediate') return this.immediateResult;
    if (this.pendingResult) {
      const res = this.pendingResult;
      this.pendingResult = undefined;
      return res;
    }
    return new Promise<ReleaseProcessResult>((resolve) => this.resolvers.push(resolve));
  }

  async terminateProcessTree(pid: number): Promise<'exited' | 'unproven'> {
    this.terminatedPids.push(pid);
    return 'exited';
  }

  finish(result: ReleaseProcessResult): void {
    if (this.resolvers.length > 0) {
      const pending = this.resolvers.splice(0);
      for (const resolve of pending) resolve(result);
    } else {
      this.pendingResult = result;
    }
  }

  reset(): void {
    this.calls = 0;
    this.terminatedPids = [];
    this.pendingResult = undefined;
    this.resolvers = [];
  }
}

export function createStubGitStatus(opts: {
  available?: boolean;
  dirtyFiles?: string[];
  workspaceDirtyFiles?: string[];
  headCommit?: string | null;
  hasCommit?: boolean | ((commit: string) => boolean);
} = {}): NodeGitStatusRepository {
  const available = opts.available ?? true;
  const dirtyFiles = opts.dirtyFiles ?? [];
  const headCommit = opts.headCommit === undefined ? 'test-head-commit' : opts.headCommit;
  const wsDirty = opts.workspaceDirtyFiles ?? dirtyFiles.map((f) => (f.startsWith('content/') ? f : `content/log/${f}`));
  const ws: WorkspaceGitStatus = {
    available,
    headCommit,
    files: wsDirty.map((p) => ({ path: p, staged: false, dirty: true, statusCode: ' M' })),
    dirtyFiles: wsDirty,
  };
  return {
    snapshot: async () => ({ available, dirtyFiles: dirtyFiles.map((f) => path.basename(f)), headCommit }),
    workspaceSnapshot: async () => ({ ...ws, files: [...ws.files], dirtyFiles: [...ws.dirtyFiles] }),
    hasCommit: async (commit: string) =>
      typeof opts.hasCommit === 'function' ? opts.hasCommit(commit) : (opts.hasCommit ?? true),
  } as unknown as NodeGitStatusRepository;
}

export async function seedPreparedRelease(
  deps: { db: PrismaClient; changesRepo: ContentChangeRepositoryPort; releasesRepo: PrismaContentReleaseRepository },
  input: {
    slug: string;
    baseHash: string;
    sourceHash: string;
    appliedFileHash?: string;
    versionNote?: string | null;
    prefix?: string;
  },
) {
  const tag = `${input.prefix ?? 'rel'}-${randomUUID().slice(0, 8)}`;
  const grantId = `${tag}-grant`;
  await deps.db.authorizationGrant.create({
    data: {
      id: grantId,
      revision: 1,
      principalType: 'user',
      principalId: 'owner',
      origin: 'admin',
      actions: ['content:apply', 'content:publish'],
      resourceScope: { type: 'content', id: input.slug },
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const change = await deps.changesRepo.ensureApplied({
    slug: input.slug,
    baseHash: input.baseHash,
    targetHash: input.appliedFileHash ?? input.sourceHash,
    grantId,
    actor: 'owner',
  });
  const binding = {
    action: 'publish-website' as const,
    target: { kind: 'content' as const, slug: input.slug },
    baseHash: input.baseHash,
    candidateHash: input.sourceHash,
    grantId: 'grant-publish-owner',
    grantRevision: 1,
  };
  return deps.releasesRepo.createOnce({
    id: `${tag}-rel`,
    changeId: change.id,
    target: { kind: 'content', slug: input.slug },
    baseHash: input.baseHash,
    sourceHash: input.sourceHash,
    versionNote: input.versionNote ?? null,
    publishApproval: {
      id: `${tag}-appr`,
      binding,
      bindingHash: contentApprovalHash(binding),
      approvedBy: 'owner',
      approvedAt: new Date().toISOString(),
    },
    requestKey: `${tag}-req`,
  });
}

export async function setupContentReleaseHarness(options: {
  prefix?: string;
  adminToken?: string;
  siteOrigin?: string;
  withVersionsDir?: boolean;
  withSnapshotDir?: boolean;
  withAppModule?: boolean;
  http?: boolean;
  git?: NodeGitStatusRepository;
  runner?: unknown;
  verifier?: unknown;
  overrides?: Array<[any, any]>;
} = {}): Promise<{
  moduleRef: TestingModule;
  app: INestApplication | null;
  baseUrl: string;
  service: ContentReleaseService;
  releasesRepo: PrismaContentReleaseRepository;
  changesRepo: ContentChangeRepositoryPort;
  contentDir: string;
  runsDir: string;
  lockFile: string;
  versionsDir?: string;
  snapshotDir?: string;
  db: () => PrismaClient;
  cleanup: () => Promise<void>;
}> {
  const prefix = options.prefix ?? 'walker-cr-';
  const contentDir = await createTempDir(`${prefix}content-`);
  const runsDir = await createTempDir(`${prefix}runs-`);
  const lockDir = await createTempDir(`${prefix}lock-`);
  const lockFile = path.join(lockDir, 'content-publish.lock');
  const versionsDir = options.withVersionsDir ? await createTempDir(`${prefix}versions-`) : undefined;
  const snapshotDir = options.withSnapshotDir ? await createTempDir(`${prefix}snapshots-`) : undefined;

  const restoreEnv = applyEnvOverrides({
    CONTENT_LOG_DIR: contentDir,
    WALKER_RUNS_DIR: runsDir,
    WALKER_CONTENT_LOCK_PATH: lockFile,
    ...(options.adminToken ? { WALKER_ADMIN_TOKEN: options.adminToken } : {}),
    ...(options.siteOrigin ? { WALKER_SITE_ORIGIN: options.siteOrigin } : {}),
    ...(versionsDir ? { ARTICLE_VERSIONS_DIR: versionsDir } : {}),
    ...(snapshotDir ? { WALKER_PUBLIC_SNAPSHOT_DIR: snapshotDir } : {}),
  });

  const overrides: Array<[any, any]> = [...(options.overrides ?? [])];
  if (options.git) overrides.push([NodeGitStatusRepository, options.git]);
  if (options.runner) overrides.push([GitPlumbingContentReleaseRunner, options.runner]);
  if (options.verifier) overrides.push([HttpWebsiteDeploymentVerifier, options.verifier]);

  const ctx = await bootKernelTestContext({
    imports: options.withAppModule ? [AppModule] : undefined,
    overrides,
    http: options.http,
  });

  return {
    moduleRef: ctx.moduleRef,
    app: ctx.app,
    baseUrl: ctx.baseUrl,
    service: ctx.moduleRef.get(ContentReleaseService),
    releasesRepo: ctx.moduleRef.get(PrismaContentReleaseRepository),
    changesRepo: ctx.moduleRef.get(CONTENT_CHANGE_REPOSITORY),
    contentDir,
    runsDir,
    lockFile,
    versionsDir,
    snapshotDir,
    db: () => ctx.moduleRef.get(PrismaAdapter).requireClient(),
    cleanup: async () => {
      await ctx.close();
      restoreEnv();
      await removeTempDirs([contentDir, runsDir, lockDir, versionsDir, snapshotDir]);
    },
  };
}
