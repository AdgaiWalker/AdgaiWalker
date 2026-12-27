import { HttpStatus, Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  findGoodloopPageByIwalkSlug,
  type GoodloopMutationResponse,
  type GoodloopPublishRecord,
} from '@walker/shared/goodloop';
import { ApiError, validationError } from '../common/http-error';
import { KeyedRetryScheduler } from '../common/retry-scheduler';
import { readGoodloopRepoSnapshot } from './goodloop-git.plumbing';
import {
  HttpGoodloopLiveVerifier,
  type GoodloopLiveVerifierPort,
} from './goodloop-sync.remote';
import { GoodloopSyncStore } from './goodloop-sync.store';
import { buildRecordsBySlug } from './goodloop-tree.presenter';

export interface GoodloopServicePorts {
  liveVerifier?: GoodloopLiveVerifierPort;
  resolveGoodloopRepoDir?: () => string | null;
  verifyBackoffDelaysMs?: readonly number[];
  backoffEnvOverride?: string;
  remote?: string;
  branch?: string;
}

export const GOODLOOP_SERVICE_PORTS = Symbol('GOODLOOP_SERVICE_PORTS');

/** 与 iwalk 内容发布保持完全一致的退避核对节奏 */
const DEFAULT_VERIFY_BACKOFF_MS = [20_000, 30_000, 45_000, 60_000, 60_000, 60_000] as const;
const GOODLOOP_BACKOFF_ENV_VAR = 'WALKER_GOODLOOP_VERIFY_DELAY_MS';

export function sanitizeGoodloopErrorMessage(message: string): string {
  return message
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]',
    )
    .replace(/(https?:\/\/)[^:@/\s]+:[^@/\s]+@/gi, '$1[REDACTED]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]')
    .slice(0, 300);
}

@Injectable()
export class GoodloopVerifierService implements OnModuleDestroy {
  private readonly scheduler = new KeyedRetryScheduler();
  private readonly liveVerifier: GoodloopLiveVerifierPort;
  private readonly verifyBackoffDelaysMs: readonly number[];
  private readonly backoffEnvOverride: string;

  constructor(
    @Inject(GoodloopSyncStore)
    private readonly store: GoodloopSyncStore,
    @Optional()
    @Inject(GOODLOOP_SERVICE_PORTS)
    ports?: GoodloopServicePorts,
  ) {
    this.liveVerifier = ports?.liveVerifier ?? new HttpGoodloopLiveVerifier();
    this.verifyBackoffDelaysMs = ports?.verifyBackoffDelaysMs ?? DEFAULT_VERIFY_BACKOFF_MS;
    this.backoffEnvOverride = ports?.backoffEnvOverride ?? GOODLOOP_BACKOFF_ENV_VAR;
  }

  onModuleDestroy(): void {
    this.scheduler.clearAll();
  }

  async runLiveVerifyOnce(record: GoodloopPublishRecord): Promise<{
    verified: boolean;
    nextRecord: GoodloopPublishRecord;
  }> {
    const mode = record.action === 'remove' && record.removedFile ? 'absent' : 'present';
    const result = await this.liveVerifier.verifyLivePage({
      url: record.url,
      mode,
      expectedTitle: mode === 'present' ? record.expectedTitle : null,
      expectedSnippet: mode === 'present' ? record.expectedSnippet : null,
    });

    if (result.ok) {
      const nextState = record.action === 'remove' ? 'REMOVED' : 'LIVE';
      const updated = await this.store.update(record.doc, (current) => ({
        ...(current ?? record),
        state: nextState,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: new Date().toISOString(),
      }));
      return { verified: true, nextRecord: updated };
    }

    return {
      verified: false,
      nextRecord: {
        ...record,
        lastErrorCode: result.reason ?? 'goodloop-not-live-yet',
        lastErrorMessage: sanitizeGoodloopErrorMessage(
          result.reason ?? 'Goodloop 页面尚未检测到更新',
        ),
        updatedAt: new Date().toISOString(),
      },
    };
  }

  scheduleLiveVerification(record: GoodloopPublishRecord): void {
    this.scheduler.schedule(
      record.doc,
      this.verifyBackoffDelaysMs,
      async () => {
        const latest = await this.store.get(record.doc);
        if (!latest || latest.idempotencyKey !== record.idempotencyKey || latest.state !== 'VERIFYING') {
          return true;
        }
        const check = await this.runLiveVerifyOnce(latest);
        return check.verified;
      },
      {
        overrideEnvVar: this.backoffEnvOverride,
        onExhausted: async (err) => {
          const latest = await this.store.get(record.doc);
          if (!latest || latest.idempotencyKey !== record.idempotencyKey || latest.state !== 'VERIFYING') {
            return;
          }
          const detail = err
            ? sanitizeGoodloopErrorMessage(err instanceof Error ? err.message : String(err))
            : 'Goodloop 页面尚未生效，可点击重试核对';
          await this.store.upsert({
            ...latest,
            state: 'VERIFY_TIMEOUT',
            lastErrorCode: 'goodloop-verify-timeout',
            lastErrorMessage: detail,
            updatedAt: new Date().toISOString(),
          });
        },
      },
    );
  }

  async reconcile(repoDir: string, slugOrDoc: string): Promise<GoodloopMutationResponse> {
    const key = slugOrDoc.trim();
    if (!key) {
      throw validationError('必须提供 doc 或 slug');
    }
    const snapshot = await readGoodloopRepoSnapshot(repoDir);
    const all = await this.store.readAll();
    const bySlug = buildRecordsBySlug(all);
    const location = findGoodloopPageByIwalkSlug(snapshot.tree, key);
    const record =
      all[key] ??
      bySlug[key] ??
      (location ? all[location.page.doc] : undefined) ??
      null;

    if (!record) {
      throw new ApiError('goodloop-record-not-found', HttpStatus.NOT_FOUND, `找不到 Goodloop 发布记录：${key}`);
    }

    const check = await this.runLiveVerifyOnce(record);
    if (check.verified) {
      this.scheduler.cancel(record.doc);
      return { record: check.nextRecord, tree: snapshot.tree };
    }

    const updated = await this.store.upsert({
      ...check.nextRecord,
      state: 'VERIFY_TIMEOUT',
      lastErrorCode: check.nextRecord.lastErrorCode ?? 'goodloop-verify-timeout',
      lastErrorMessage: check.nextRecord.lastErrorMessage ?? 'Goodloop 页面尚未生效，可稍后重试',
      updatedAt: new Date().toISOString(),
    });
    return { record: updated, tree: snapshot.tree };
  }

  async resumePendingVerifications(): Promise<void> {
    const pending = await this.store.listInProgress();
    for (const record of pending) {
      if (record.state === 'VERIFYING') {
        this.scheduleLiveVerification(record);
      } else if (record.state === 'COMMITTING') {
        // 进程在提交阶段中断：转为 FAILED 提示人工核对后重试
        await this.store.upsert({
          ...record,
          state: 'FAILED',
          lastErrorCode: 'goodloop-commit-interrupted',
          lastErrorMessage: '上次发布在提交阶段中断，请确认树状态后重试',
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }
}
