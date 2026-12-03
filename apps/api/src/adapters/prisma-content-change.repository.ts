import {
  Inject,
  Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ContentChange as ContentChangeRow, Prisma } from '@prisma/client';
import {
  isContentApprovalBinding,
  isContentChangeState,
  isContentOpaqueId,
  isContentSha256,
  isContentTarget,
  type ContentApproval,
  type ContentChange,
  } from '@walker/shared';
import { ApiError,
  storageUnavailable,
  validationError } from '../common/http-error';
import { PrismaAdapter } from './prisma.adapter';
import { contentApprovalHash, isPersistableContentApproval } from './content-approval.persistence';

export interface EnsureAppliedContentChangeInput {
  slug: string;
  baseHash: string;
  targetHash: string;
  grantId?: string;
  actor?: string;
}

type ContentChangeClient = Pick<Prisma.TransactionClient, 'contentChange'>;
type ContentChangePrismaLike = { getClient(): ContentChangeClient | null; requireClient?: () => ContentChangeClient };

function view(row: ContentChangeRow): ContentChange {
  if (row.action !== 'apply-candidate' || !isContentChangeState(row.state) ||
      !isContentSha256(row.baseHash) || !isContentSha256(row.candidateHash) ||
      !isContentTarget({ kind: 'content', slug: row.targetSlug }) ||
      (row.appliedHash !== null && !isContentSha256(row.appliedHash))) {
    throw new ApiError('content-record-invalid', 500, '内容候选记录字段无效');
  }
  const approval = approvalFromRow(row);
  if (['APPROVED', 'APPLYING', 'APPLIED', 'UNKNOWN'].includes(row.state) && !approval) {
    throw new ApiError('content-record-invalid', 500, '候选状态缺少批准快照');
  }
  if (row.state === 'APPLIED' && row.appliedHash !== row.candidateHash) {
    throw new ApiError('content-record-invalid', 500, '已应用候选的正文 hash 不匹配');
  }
  return {
    id: row.id,
    action: 'apply-candidate',
    target: { kind: 'content', slug: row.targetSlug },
    baseHash: row.baseHash,
    candidateHash: row.candidateHash,
    candidateRef: row.candidateRef,
    sourceRunId: row.sourceRunId,
    state: row.state,
    applyApproval: approval,
    appliedHash: row.appliedHash,
    requestKey: row.requestKey,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function approvalFromRow(row: ContentChangeRow): ContentApproval<'apply-candidate'> | null {
  const parts = [row.applyApprovalId, row.applyApprovalHash, row.applyGrantId,
    row.applyGrantRevision, row.applyApprovedBy, row.applyApprovedAt];
  if (parts.every((part) => part === null)) return null;
  if (parts.some((part) => part === null)) {
    throw new ApiError('content-record-invalid', 500, '内容候选批准快照不完整');
  }
  const binding = {
    action: 'apply-candidate' as const,
    target: { kind: 'content' as const, slug: row.targetSlug },
    baseHash: row.baseHash,
    candidateHash: row.candidateHash,
    grantId: row.applyGrantId!,
    grantRevision: row.applyGrantRevision!,
  };
  if (!isContentApprovalBinding(binding) || !isContentOpaqueId(row.applyApprovalId) ||
      !isContentSha256(row.applyApprovalHash) || row.applyApprovalHash !== contentApprovalHash(binding) ||
      !isContentOpaqueId(row.applyApprovedBy)) {
    throw new ApiError('content-record-invalid', 500, '内容候选批准快照无效');
  }
  const approval = {
    id: row.applyApprovalId,
    binding,
    bindingHash: row.applyApprovalHash,
    approvedBy: row.applyApprovedBy,
    approvedAt: row.applyApprovedAt!.toISOString(),
  };
  if (!isPersistableContentApproval(approval, binding)) {
    throw new ApiError('content-record-invalid', 500, '内容候选批准快照无效');
  }
  return approval;
}

@Injectable()
export class PrismaContentChangeRepository {
  constructor(@Inject(PrismaAdapter) private readonly prisma: ContentChangePrismaLike) {}

  private db(): ContentChangeClient {
    if (this.prisma.requireClient) return this.prisma.requireClient();
    const db = this.prisma.getClient();
    if (!db) throw storageUnavailable();
    return db;
  }

  async findById(id: string): Promise<ContentChange | null> {
    const row = await this.db().contentChange.findUnique({ where: { id } });
    return row ? view(row) : null;
  }

  async ensureApplied(input: EnsureAppliedContentChangeInput): Promise<ContentChange> {
    if (!isContentTarget({ kind: 'content', slug: input.slug }) ||
        !isContentSha256(input.baseHash) || !isContentSha256(input.targetHash) ||
        input.baseHash === input.targetHash) {
      throw validationError('内容变更目标或版本 hash 无效');
    }
    const existing = await this.db().contentChange.findFirst({
      where: { targetSlug: input.slug, state: 'APPLIED', appliedHash: input.targetHash },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) return view(existing);

    const binding = {
      action: 'apply-candidate' as const,
      target: { kind: 'content' as const, slug: input.slug },
      baseHash: input.baseHash,
      candidateHash: input.targetHash,
      grantId: input.grantId || 'grant-manual-owner',
      grantRevision: 1,
    };
    const row = await this.db().contentChange.create({
      data: {
        id: `chg_man_${randomUUID().slice(0, 12)}`,
        targetSlug: input.slug,
        baseHash: input.baseHash,
        candidateHash: input.targetHash,
        candidateRef: `manual_${input.slug}`.slice(0, 100),
        sourceRunId: null,
        state: 'APPLIED',
        applyApprovalId: randomUUID(),
        applyApprovalHash: contentApprovalHash(binding),
        applyGrantId: binding.grantId,
        applyGrantRevision: 1,
        applyApprovedBy: input.actor || 'owner',
        applyApprovedAt: new Date(),
        appliedHash: input.targetHash,
        requestKey: `man_chg_${input.slug}_${input.targetHash.slice(0, 16)}_${Date.now()}_${randomUUID().slice(0, 6)}`,
      },
    });
    return view(row);
  }
}
