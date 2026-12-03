/** 无工作树单篇原子发布适配器（替代重型 pnpm content:publish 子进程） */
import { Injectable } from '@nestjs/common';
import { resolveContentRepoRoot } from './content-log-dir';
import { publishSingleArticle } from './git-content-plumbing';

export interface ReleaseProcessResult {
  ok: boolean;
  timedOut: boolean;
  exitProof: 'exited' | 'unproven';
  gitCommit?: string | null;
  conflict?: boolean;
  error?: string;
}

export interface RunReleaseTarget {
  slug: string;
  ext: '.md' | '.mdx';
  rawContent: string;
  versionNote?: string | null;
  releaseId: string;
}

export interface RunReleaseOptions {
  signal?: AbortSignal;
  target?: RunReleaseTarget;
}

@Injectable()
export class GitPlumbingContentReleaseRunner {
  async runRelease(options?: RunReleaseOptions): Promise<ReleaseProcessResult> {
    const target = options?.target;
    if (!target) {
      return { ok: false, timedOut: false, exitProof: 'exited', error: 'missing-release-target' };
    }
    const repoRoot = resolveContentRepoRoot();
    if (!repoRoot) {
      return { ok: false, timedOut: false, exitProof: 'exited', error: 'content-repo-root-not-found' };
    }
    const res = await publishSingleArticle({ repoRoot, ...target });
    if (!res.ok) {
      return {
        ok: false,
        timedOut: false,
        exitProof: 'exited',
        conflict: res.conflict === true,
        error: res.error || 'publish-failed',
      };
    }
    return {
      ok: true,
      timedOut: false,
      exitProof: 'exited',
      gitCommit: res.commit ?? null,
    };
  }
}
