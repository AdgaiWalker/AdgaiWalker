import { Inject, Injectable } from '@nestjs/common';
import { validationError } from '../common/http-error';
import {
  type LogResourceInput,
  type LogResourceRecord,
  PrismaLogResourceRepository,
  type LogRetentionPolicy,
} from '../adapters/prisma-log-resource.repository';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_DETAIL_RETENTION_DAYS = 90;
export const DEFAULT_AGGREGATE_RETENTION_DAYS = 365;

export type LogResourceView = LogResourceRecord & {
  expiresAt: string;
  expired: boolean;
};

@Injectable()
export class LogResourceService {
  constructor(
    @Inject(PrismaLogResourceRepository) private readonly resources: PrismaLogResourceRepository,
  ) {}

  async register(input: LogResourceInput): Promise<boolean> {
    if (input.conversationId && !input.allowDuringDeletion && await this.resources.hasDeletionTombstone(input.conversationId)) return false;
    await this.resources.register(input);
    return true;
  }

  async resourcesForConversation(conversationId: string, now = new Date()): Promise<LogResourceView[]> {
    const [policy, registered] = await Promise.all([
      this.getPolicy(),
      this.resources.forConversation(conversationId),
    ]);
    return registered
      .map((resource) => this.view(resource, policy, now))
      .sort((left, right) => left.resourceCreatedAt.getTime() - right.resourceCreatedAt.getTime());
  }

  async expiredResources(now = new Date(), limit = 500): Promise<LogResourceView[]> {
    const policy = await this.getPolicy();
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 1_000) : 500;
    const registered = await this.resources.expired({
      detailBefore: new Date(now.getTime() - policy.detailRetentionDays * DAY_MS),
      aggregateBefore: new Date(now.getTime() - policy.aggregateRetentionDays * DAY_MS),
      limit: safeLimit,
    });
    return registered
      .map((resource) => this.view(resource, policy, now))
      .filter((resource) => resource.expired)
      .sort((left, right) => Date.parse(left.expiresAt) - Date.parse(right.expiresAt))
      .slice(0, safeLimit);
  }

  getPolicy(): Promise<LogRetentionPolicy> {
    return this.resources.getPolicy();
  }

  async updatePolicy(input: { detailRetentionDays: number; aggregateRetentionDays: number }): Promise<LogRetentionPolicy> {
    if (!Number.isInteger(input.detailRetentionDays) || input.detailRetentionDays < 1 || input.detailRetentionDays > DEFAULT_DETAIL_RETENTION_DAYS ||
        !Number.isInteger(input.aggregateRetentionDays) || input.aggregateRetentionDays < 1 || input.aggregateRetentionDays > DEFAULT_AGGREGATE_RETENTION_DAYS) {
      throw validationError('log-retention-invalid');
    }
    return this.resources.updatePolicy(input);
  }

  private view(resource: LogResourceRecord, policy: LogRetentionPolicy, now: Date): LogResourceView {
    const days = resource.resourceType === 'daily-aggregate'
      ? policy.aggregateRetentionDays
      : policy.detailRetentionDays;
    const expiresAt = new Date(resource.resourceCreatedAt.getTime() + days * DAY_MS);
    return { ...resource, expiresAt: expiresAt.toISOString(), expired: expiresAt <= now };
  }
}
