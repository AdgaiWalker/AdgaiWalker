import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import type { ContentApproval, ContentChange } from '@walker/shared';
import { contentApprovalHash } from '../adapters/content-approval.persistence';
import { sha256Hex } from '../common/crypto';
import { ApiError, getApiErrorCode, validationError } from '../common/http-error';
import { CONTENT_LOCK, type ContentLockPort } from '../ports/content-lock.port';
import { newId } from '../common/ids';
import { CONTENT_CHANGE_REPOSITORY, type ContentChangeRepositoryPort } from '../ports/content-change.repository';
import { CONTENT_FILE_REPOSITORY, type ContentFileRepositoryPort } from '../ports/content-file.repository';
import { type ContentApproveInput, type ContentMutationInput, type ContentMutationPort, type ContentProposeInput } from '../ports/content-mutation.port';
import { OPERATIONS_JOURNAL, type OperationsJournalPort } from '../ports/operations-journal.port';
import { CANDIDATE_FILE_REPOSITORY, type CandidateFileRepositoryPort } from '../ports/candidate-file.repository';
import { AUTHORIZATION_REPOSITORY, type AuthorizationRepositoryPort } from '../ports/authorization.repository';
import { AGENT_REVISION_REPOSITORY, type AgentRevisionRepositoryPort } from '../ports/agent-revision.repository';
import { AgentExecutionService } from '../execution/agent-execution.service';
import { proposeContentCandidate } from './content-propose';

@Injectable()
export class ContentMutationService implements ContentMutationPort {
  constructor(
    @Inject(CONTENT_CHANGE_REPOSITORY) private readonly changes: ContentChangeRepositoryPort,
    @Inject(CONTENT_FILE_REPOSITORY) private readonly files: ContentFileRepositoryPort,
    @Inject(OPERATIONS_JOURNAL) private readonly journal: OperationsJournalPort,
    @Inject(CANDIDATE_FILE_REPOSITORY) private readonly candidateFiles: CandidateFileRepositoryPort,
    @Inject(AUTHORIZATION_REPOSITORY) private readonly grants: AuthorizationRepositoryPort,
    @Inject(AGENT_REVISION_REPOSITORY) private readonly agents: AgentRevisionRepositoryPort,
    @Inject(AgentExecutionService) private readonly execution: AgentExecutionService,
    @Optional() @Inject(CONTENT_LOCK) private readonly contentLock?: ContentLockPort,
  ) {}

  private async assertNotLocked(): Promise<void> {
    if (!this.contentLock) return;
    if (await this.contentLock.isLocked()) {
      throw new ApiError('content-locked', HttpStatus.CONFLICT, '工作区正在执行发布，内容已锁定禁止修改');
    }
  }

  propose(input: ContentProposeInput): Promise<ContentChange> {
    return proposeContentCandidate(
      {
        changes: this.changes,
        files: this.files,
        grants: this.grants,
        agents: this.agents,
        execution: this.execution,
        candidateFiles: this.candidateFiles,
      },
      input,
    );
  }

  async approve(input: ContentApproveInput): Promise<ContentChange> {
    if (!input.changeId || !input.grantId || !input.actor) {
      throw validationError('参数 changeId, grantId, actor 均为必需');
    }
    const change = await this.requireChange(input.changeId);
    if (change.state === 'APPROVED') {
      if (change.applyApproval?.binding.grantId === input.grantId) {
        return change;
      }
      throw new ApiError('content-approval-conflict', 409, '内容候选已处于已批准状态');
    }
    if (change.state !== 'PROPOSED') {
      throw new ApiError('content-approval-conflict', 409, '只有 PROPOSED 状态的候选可以批准');
    }

    const doc = await this.files.get(change.target.slug);
    if (!doc || doc.hash !== change.baseHash) {
      throw new ApiError('content-base-conflict', 409, '正本内容已有新修改，与候选基线冲突，无法批准');
    }

    const grant = await this.assertValidGrant(input.grantId, {
      action: 'content:approve',
      slug: change.target.slug,
      revokedMessage: '授权无效、已撤销或已到期',
      actionMessage: '授权不包含 content:approve 权限',
    });

    const binding = {
      action: 'apply-candidate' as const,
      target: change.target,
      baseHash: change.baseHash,
      candidateHash: change.candidateHash,
      grantId: grant.id,
      grantRevision: grant.revision,
    };
    const approval: ContentApproval<'apply-candidate'> = {
      id: randomUUID(),
      binding,
      bindingHash: contentApprovalHash(binding),
      approvedBy: input.actor,
      approvedAt: new Date().toISOString(),
    };

    const approved = await this.changes.recordApproval({ id: change.id, approval });

    await this.journal.transaction((tx) =>
      tx.appendAudit({
        id: randomUUID(),
        actor: input.actor,
        action: 'content.candidate.approved',
        targetType: 'content-change',
        targetId: change.id,
        beforeHash: change.baseHash,
        afterHash: change.candidateHash,
        outcome: 'approved',
        requestId: newId(),
      }),
    ).catch(() => {});

    return approved;
  }

  async apply(input: ContentMutationInput) {
    await this.assertNotLocked();
    const change = await this.requireChange(input.changeId);
    const candidateRaw = await this.resolveCandidateRaw(change, input.candidateRaw);
    if (change.state === 'APPLIED' && change.appliedHash === change.candidateHash) return change;

    if (change.state === 'APPROVED') {
      if (!change.applyApproval) {
        throw new ApiError('content-approval-missing', 409, '内容候选尚未获得有效审批');
      }
      await this.assertValidGrant(change.applyApproval.binding.grantId, {
        action: 'content:apply',
        expectedRevision: change.applyApproval.binding.grantRevision,
        revokedMessage: '审批所依据的授权已撤销或到期，无法执行应用',
        actionMessage: '授权不包含 content:apply 权限',
      });

      const current = await this.files.get(change.target.slug);
      if (!current || current.hash !== change.baseHash) {
        throw new ApiError('content-base-conflict', 409, '正本内容与批准时的基线不一致，已发生冲突');
      }

      await this.changes.beginApply({ id: change.id, actor: input.actor, requestId: input.requestId });
    } else if (change.state !== 'APPLYING') {
      throw new ApiError('content-apply-conflict', 409, '内容候选尚未批准或已离开可应用状态');
    }

    return this.reconcile({ ...input, candidateRaw });
  }

  async reconcile(input: ContentMutationInput) {
    const change = await this.requireChange(input.changeId);
    const candidateRaw = await this.resolveCandidateRaw(change, input.candidateRaw);
    if (change.state === 'APPLIED' && change.appliedHash === change.candidateHash) return change;
    if (change.state !== 'APPLYING') {
      throw new ApiError('content-apply-conflict', 409, '只有 APPLYING 候选可以恢复');
    }

    const current = await this.files.get(change.target.slug);
    const currentHash = current?.hash ?? null;
    if (currentHash === change.candidateHash) {
      return this.finishApplied(input, change.candidateHash);
    }
    if (currentHash !== change.baseHash) {
      return this.finishConflict(input, currentHash);
    }

    let saved;
    try {
      saved = await this.files.save(change.target.slug, candidateRaw, change.baseHash);
    } catch (error) {
      const afterFailure = await this.files.get(change.target.slug);
      const observedHash = afterFailure?.hash ?? null;
      if (observedHash === change.candidateHash) return this.finishApplied(input, observedHash);
      if (observedHash !== change.baseHash) {
        return this.finishConflict(input, observedHash);
      }
      throw error;
    }

    if (saved.hash !== change.candidateHash) {
      return this.finishConflict(input, saved.hash);
    }
    return this.finishApplied(input, saved.hash);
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
  }) {
    await this.assertNotLocked();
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

  private async assertValidGrant(
    grantId: string,
    opts: {
      action: 'content:approve' | 'content:apply';
      slug?: string;
      expectedRevision?: number;
      revokedMessage: string;
      actionMessage: string;
    },
  ) {
    const grant = await this.grants.find(grantId);
    if (!grant || grant.revokedAt !== null || !grant.expiresAt || Date.parse(grant.expiresAt) <= Date.now()) {
      throw new ApiError('grant-denied', 403, opts.revokedMessage);
    }
    if (opts.expectedRevision !== undefined && grant.revision !== opts.expectedRevision) {
      throw new ApiError('grant-denied', 403, '授权修订版本已发生变更，原审批失效');
    }
    if (!grant.actions.includes(opts.action)) {
      throw new ApiError('grant-denied', 403, opts.actionMessage);
    }
    if (opts.slug && (grant.resourceScope.kind !== 'content' || !grant.resourceScope.ids.includes(opts.slug))) {
      throw new ApiError('grant-denied', 403, '授权范围不包含该文章');
    }
    return grant;
  }

  private async finishConflict(input: ContentMutationInput, observedHash: string | null) {
    return this.changes.finishApply({
      id: input.changeId,
      actor: input.actor,
      requestId: input.requestId,
      outcome: 'CONFLICT',
      observedHash,
    });
  }

  private async finishApplied(input: ContentMutationInput, observedHash: string) {
    return this.changes.finishApply({
      id: input.changeId,
      actor: input.actor,
      requestId: input.requestId,
      outcome: 'APPLIED',
      observedHash,
    });
  }

  private async requireChange(id: string) {
    const change = await this.changes.findById(id);
    if (!change) throw new ApiError('content-change-not-found', 404, '找不到内容候选');
    return change;
  }

  private async resolveCandidateRaw(change: { candidateHash: string; candidateRef: string }, inputRaw?: string): Promise<string> {
    if (typeof inputRaw === 'string' && inputRaw.length > 0) {
      this.assertCandidate(change.candidateHash, inputRaw);
      return inputRaw;
    }
    const record = await this.candidateFiles.read(change.candidateRef);
    if (!record) {
      throw new ApiError('candidate-file-not-found', 404, `找不到候选正文文件：${change.candidateRef}`);
    }
    this.assertCandidate(change.candidateHash, record.raw);
    return record.raw;
  }

  private assertCandidate(expectedHash: string, raw: string) {
    if (sha256Hex(raw) !== expectedHash) throw validationError('候选正文 hash 与已批准版本不匹配');
  }
}
