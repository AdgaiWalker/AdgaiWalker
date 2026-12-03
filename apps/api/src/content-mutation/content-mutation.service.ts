import {
  HttpStatus,
  Inject,
  Injectable,
  Optional } from '@nestjs/common';
import { sha256Hex } from '../common/crypto';
import { ApiError,
  getApiErrorCode } from '../common/http-error';
import { newId } from '../common/ids';
import { FsContentLock } from '../adapters/fs-content-lock';
import { FsContentFileRepository } from '../adapters/fs-content-file.repository';
import { PrismaOperationsJournal } from '../adapters/prisma-operations-journal';

@Injectable()
export class ContentMutationService {
  constructor(
    @Inject(FsContentFileRepository) private readonly files: FsContentFileRepository,
    @Inject(PrismaOperationsJournal) private readonly journal: PrismaOperationsJournal,
    @Optional() @Inject(FsContentLock) private readonly contentLock?: FsContentLock,
  ) {}

  private async assertNotLocked(heldLockId?: string): Promise<void> {
    if (!this.contentLock) return;
    const blocked = heldLockId
      ? await this.contentLock.isHeldByOther(heldLockId)
      : await this.contentLock.isLocked();
    if (blocked) {
      throw new ApiError('content-locked', HttpStatus.CONFLICT, '工作区正在执行发布，内容已锁定禁止修改');
    }
  }

  private async appendManualSaveAudit(
    input: { slug: string; expectedHash: string | null; actor: string; requestId: string },
    details: { action: string; afterHash: string | null; outcome: string; errorCode: string; errorMessage: string },
  ): Promise<void> {
    try {
      await this.journal.transaction((tx) => tx.appendAudit({
        id: newId(),
        actor: input.actor,
        action: details.action,
        targetType: 'content',
        targetId: input.slug,
        beforeHash: input.expectedHash,
        afterHash: details.afterHash,
        outcome: details.outcome,
        requestId: input.requestId,
      }));
    } catch {
      throw new ApiError(details.errorCode, 503, details.errorMessage);
    }
  }

  async saveManual(input: {
    slug: string;
    raw: string;
    expectedHash: string | null;
    actor: string;
    requestId: string;
    heldLockId?: string;
  }) {
    await this.assertNotLocked(input.heldLockId);
    const afterHash = sha256Hex(input.raw);
    await this.appendManualSaveAudit(input, {
      action: 'content.manual-save.intent',
      afterHash,
      outcome: 'saving',
      errorCode: 'content-audit-unavailable',
      errorMessage: '保存审计不可用，正文未写入',
    });

    let saved;
    try {
      saved = await this.files.save(input.slug, input.raw, input.expectedHash);
    } catch (error) {
      const current = await this.files.get(input.slug).catch(() => null);
      const isConflict = getApiErrorCode(error) === 'content-version-conflict';
      await this.appendManualSaveAudit(input, {
        action: isConflict ? 'content.manual-save.conflict' : 'content.manual-save.failed',
        afterHash: current?.hash ?? null,
        outcome: isConflict ? 'conflict' : 'failed',
        errorCode: 'content-save-audit-unavailable',
        errorMessage: '保存失败且结果审计不可用，请重新读取当前版本',
      });
      throw error;
    }

    await this.appendManualSaveAudit(input, {
      action: 'content.manual-save.completed',
      afterHash: saved.hash,
      outcome: 'saved',
      errorCode: 'content-save-audit-unavailable',
      errorMessage: '正文已写入，但结果审计暂未确认；请重新读取正文版本',
    });
    return saved;
  }
}
