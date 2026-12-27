import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy } from '@nestjs/common';
import path from 'node:path';
import type {
  ContentDraftBackupResult,
  ContentSyncPullResult,
  ContentSyncStatus,
} from '@walker/shared/ops';
import { FsContentLock } from '../adapters/fs-content-lock';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';
import { R2LiveContentPublisher } from '../adapters/r2-live-content.publisher';
import { resolveContentRepoRoot } from '../adapters/content-log-dir';
import {
  backupDraftsToBranch,
  fetchRemoteMain,
  inspectRemoteSyncStatus,
  syncFromRemote,
} from '../adapters/git-content-plumbing';
import { fetchVerifiedPublicManifest } from '../adapters/live-public-manifest';
import { runWithContentLock } from '../common/content-lock-helper';
import { KeyedRetryScheduler } from '../common/retry-scheduler';

const CACHE_TTL_MS = 30_000;
const SNAPSHOT_SYNC_DELAYS_MS = [45_000, 105_000] as const;

@Injectable()
export class ContentSyncService implements OnModuleDestroy {
  private readonly logger = new Logger(ContentSyncService.name);
  private readonly snapshotSyncScheduler = new KeyedRetryScheduler();
  private cachedStatus: ContentSyncStatus | null = null;
  private cachedCwd: string | null = null;
  private snapshotEpoch = 0;
  private lastFetchTime = 0;
  private lastFetchError: string | null = null;
  private lastConflicts: string[] = [];
  private lastDraftBackupCommit: string | null = null;
  private inflightFetch: Promise<void> | null = null;
  private webhookRunning = false;
  private webhookPendingRerun = false;
  private webhookTimer: ReturnType<typeof setImmediate> | null = null;
  private destroyed = false;

  constructor(
    @Optional()
    @Inject(FsContentLock)
    private readonly lock?: FsContentLock,
    @Optional()
    @Inject(FsPublicSnapshotRepository)
    private readonly snapshots?: FsPublicSnapshotRepository,
    @Optional()
    @Inject(R2LiveContentPublisher)
    private readonly livePublisher?: R2LiveContentPublisher,
  ) {}

  onModuleDestroy(): void {
    this.destroyed = true;
    if (this.webhookTimer) {
      clearImmediate(this.webhookTimer);
      this.webhookTimer = null;
    }
    this.webhookRunning = false;
    this.webhookPendingRerun = false;
    this.snapshotSyncScheduler.clearAll();
  }

  /**
   * 获取当前内容仓与 GitHub 远端的同步状态。
   * - 非强制模式（forceFetch=false）：命中缓存直接毫秒级返回，过期时仅异步后台单飞刷新，不阻塞 HTTP；
   * - 强制模式（forceFetch=true）：显式等待一次远端 fetch，且 fetch 失败如实写入 fetchError（绝不假绿灯）。
   */
  async getStatus(forceFetch = false): Promise<ContentSyncStatus> {
    const cwd = resolveContentRepoRoot();
    if (!cwd) {
      return {
        available: false,
        behind: 0,
        ahead: 0,
        headCommit: null,
        remoteCommit: null,
        dirtyFiles: [],
        incomingFiles: [],
        lastCheckedAt: new Date().toISOString(),
        fetchError: 'content-repo-root-not-found',
      };
    }

    if (this.cachedCwd !== cwd) {
      this.cachedCwd = cwd;
      this.cachedStatus = null;
      this.snapshotEpoch++;
    }

    const now = Date.now();
    const isStale = now - this.lastFetchTime > CACHE_TTL_MS;

    if (forceFetch) {
      await this.fetchRemoteOnce(cwd);
    } else if (this.cachedStatus) {
      if (isStale) {
        void this.refreshInBackground(cwd);
      }
      return this.cachedStatus;
    } else if (process.env.NODE_ENV !== 'test') {
      // 首次冷查非阻断：先立即返回本地快照并后台单飞拉取远端指针
      void this.refreshInBackground(cwd);
    }

    return this.buildSnapshot(cwd);
  }

  private async fetchRemoteOnce(cwd: string): Promise<void> {
    if (this.inflightFetch) {
      await this.inflightFetch;
      return;
    }
    this.inflightFetch = (async () => {
      try {
        await fetchRemoteMain(cwd);
        this.lastFetchTime = Date.now();
        this.lastFetchError = null;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastFetchError = msg.split('\n')[0]?.slice(0, 180) || 'git-fetch-failed';
        this.logger.warn(`git fetch origin main 失败（已如实上报 fetchError）：${this.lastFetchError}`);
      } finally {
        this.inflightFetch = null;
      }
    })();
    await this.inflightFetch;
  }

  private async refreshInBackground(cwd: string): Promise<void> {
    try {
      await this.fetchRemoteOnce(cwd);
      if (this.destroyed) return;
      await this.buildSnapshot(cwd);
    } catch {
      // fail-open：错误已记在 lastFetchError
    }
  }

  private async buildSnapshot(cwd: string): Promise<ContentSyncStatus> {
    const epoch = this.snapshotEpoch;
    try {
      const { headCommit, remoteCommit, behind, ahead, incomingFiles, dirtyFiles } =
        await inspectRemoteSyncStatus(cwd);

      // 若之前记录的冲突文件已不再脏，自动消除冲突提示
      const dirtySet = new Set(dirtyFiles);
      this.lastConflicts = this.lastConflicts.filter((file) => dirtySet.has(file));

      const status: ContentSyncStatus = {
        available: true,
        behind,
        ahead,
        headCommit,
        remoteCommit,
        dirtyFiles,
        incomingFiles,
        lastCheckedAt: new Date().toISOString(),
        fetchError: this.lastFetchError,
        conflicts: [...this.lastConflicts],
        draftBackupCommit: this.lastDraftBackupCommit,
      };
      if (epoch === this.snapshotEpoch && (this.cachedCwd === null || this.cachedCwd === cwd)) {
        this.cachedCwd = cwd;
        this.cachedStatus = status;
      }
      return status;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`获取 Git 同步状态异常: ${msg}`);
      return {
        available: false,
        behind: 0,
        ahead: 0,
        headCommit: null,
        remoteCommit: null,
        dirtyFiles: [],
        incomingFiles: [],
        lastCheckedAt: new Date().toISOString(),
        fetchError: msg.split('\n')[0]?.slice(0, 180) || 'git-unavailable',
      };
    }
  }

  /**
   * 3-way 安全拉取：不跑 git pull --rebase --autostash，不跑 pnpm content:gen。
   * 保留无关本地草稿；同篇并发冲突显式回报并保留本地草稿不覆盖。
   */
  async pull(): Promise<ContentSyncPullResult> {
    const cwd = resolveContentRepoRoot();
    if (!cwd) {
      return { ok: false, pulledCommits: 0, incomingFiles: [], message: '内容仓目录不可用，无法同步' };
    }

    const locked = await runWithContentLock(
      this.lock,
      { owner: 'content-sync-pull', ttlMs: 60_000 },
      async () => {
        const result = await syncFromRemote({ repoRoot: cwd });
        this.lastFetchTime = Date.now();
        this.lastFetchError = result.ok || (result.conflicts?.length ?? 0) > 0 ? null : result.message;
        this.lastConflicts = (result.conflicts ?? []).map((c) => path.basename(c.path));
        this.snapshotEpoch++;
        this.cachedStatus = null;
        const snap = await this.buildSnapshot(cwd);
        if (result.ok && result.pulledCommits > 0 && snap.headCommit) {
          void this.livePublisher?.publishFromCommit(snap.headCommit, cwd);
        }
        return result;
      },
      { checkIsLockedFirst: true },
    );
    if (!locked.acquired) {
      return {
        ok: false,
        pulledCommits: 0,
        incomingFiles: [],
        message:
          locked.reason === 'already-locked'
            ? '工作区当前正处于发布加锁状态，请等待发布完成后再同步'
            : '获取内容锁失败，可能有其他发布或同步正在进行',
      };
    }
    return locked.value;
  }

  /** 将未发布的本地草稿备份到 GitHub 独立 drafts 分支（绝不触碰 main） */
  async backupDrafts(): Promise<ContentDraftBackupResult> {
    const cwd = resolveContentRepoRoot();
    if (!cwd) {
      return { ok: false, branch: 'drafts', commit: null, backedUpFiles: [], message: '内容仓目录不可用' };
    }

    const locked = await runWithContentLock(
      this.lock,
      { owner: 'content-sync-draft-backup', ttlMs: 60_000 },
      async () => {
        const res = await backupDraftsToBranch({ repoRoot: cwd });
        if (res.ok && res.commit) {
          this.lastDraftBackupCommit = res.commit;
          this.snapshotEpoch++;
          this.cachedStatus = null;
        }
        return res;
      },
      { checkIsLockedFirst: true },
    );
    if (!locked.acquired) {
      return {
        ok: false,
        branch: 'drafts',
        commit: null,
        backedUpFiles: [],
        message:
          locked.reason === 'already-locked'
            ? '工作区当前正处于发布加锁状态，请等待发布完成后再备份草稿'
            : '内容锁正被占用，请稍后重试',
      };
    }
    return locked.value;
  }

  /** 处理已通过 HMAC-SHA256 验签的 GitHub Webhook 推送事件（单飞防风暴，运行中合并并在结束后补跑一轮） */
  async handleWebhook(payload: Record<string, unknown>): Promise<{ ok: boolean; status: string; message: string }> {
    const ref = typeof payload.ref === 'string' ? payload.ref : '';
    if (ref !== 'refs/heads/main') {
      return { ok: true, status: 'ignored', message: `非 main 分支推送 (${ref})，跳过` };
    }
    if (this.destroyed) {
      return { ok: true, status: 'ignored', message: '服务正在停止，跳过同步' };
    }

    if (this.webhookRunning || this.webhookTimer) {
      this.webhookPendingRerun = true;
      return { ok: true, status: 'coalesced', message: '后台同步已在排队，合并本次通知' };
    }

    this.webhookTimer = setImmediate(() => void this.runWebhookSyncLoop());

    return { ok: true, status: 'scheduled', message: '已安排后台同步 GitHub 最新内容' };
  }

  private async runWebhookSyncLoop(): Promise<void> {
    this.webhookTimer = null;
    if (this.destroyed) return;
    this.webhookRunning = true;
    try {
      do {
        this.webhookPendingRerun = false;
        this.logger.log('GitHub Webhook 触发 3-way 自动同步...');
        const res = await this.pull();
        this.logger.log(`Webhook 自动同步结果: ${res.message}`);
        if (res.ok && res.pulledCommits > 0 && !this.destroyed) {
          this.scheduleSnapshotSync();
        }
      } while (this.webhookPendingRerun && !this.destroyed);
    } catch (err) {
      this.logger.error(`Webhook 自动同步异常: ${err}`);
    } finally {
      this.webhookRunning = false;
    }
  }

  /** 拉取线上已部署 public-manifest.json 并刷新本地问答快照指针（fail-open）。 */
  async syncPublicSnapshotFromLive(siteBase?: string): Promise<boolean> {
    if (!this.snapshots) return false;
    try {
      const manifest = await fetchVerifiedPublicManifest({ siteBase });
      const active = await this.snapshots.readActive().catch(() => null);
      if (active?.collectionHash === manifest.collectionHash) return true;
      await this.snapshots.publish(manifest);
      this.logger.log(`问答快照已自动对齐线上构建: ${manifest.collectionHash.slice(0, 12)} (${manifest.items.length} 条)`);
      return true;
    } catch {
      return false;
    }
  }

  /** Mac 推送或后台下架后，延迟对齐 Vercel 新产出的 public-manifest.json 至小影问答快照。 */
  scheduleSnapshotSync(attempt = 0): void {
    if (!this.snapshots) return;
    this.snapshotSyncScheduler.schedule(
      'snapshot-sync',
      SNAPSHOT_SYNC_DELAYS_MS,
      () => this.syncPublicSnapshotFromLive(),
      {},
      attempt,
    );
  }
}
