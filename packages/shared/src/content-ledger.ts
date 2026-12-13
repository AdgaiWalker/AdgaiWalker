/**
 * 内容阶段推导与台账读模型契约（唯一实现）。
 */
import type { ContentVisibility, PublishedPostRequiredField } from './content.js';
import type { ContentReleaseStage } from './content-change.js';
import type { ContentTranslationStatus, SecondaryLocale } from './i18n.js';

export const CONTENT_STAGES = ['draft', 'review', 'ready', 'live'] as const;
export type ContentStage = (typeof CONTENT_STAGES)[number];

export interface DeriveContentStageInput {
  visibility: ContentVisibility;
  missingFields: readonly PublishedPostRequiredField[];
  dirty: boolean;
}

export function deriveContentStage(input: DeriveContentStageInput): ContentStage {
  if (input.visibility !== 'public') return 'draft';
  if (input.missingFields.length > 0) return 'review';
  return input.dirty ? 'ready' : 'live';
}

export const CONTENT_GROUPS = ['product', 'article', 'idea', 'shop'] as const;
export type ContentGroup = (typeof CONTENT_GROUPS)[number];

const CONTENT_TYPE_TO_GROUP: Record<string, ContentGroup> = {
  project: 'product',
  tool: 'product',
  knowledge: 'article',
  learn: 'article',
  idea: 'idea',
  shop: 'shop',
};

export function validateProjectMetadata(data: Record<string, unknown>): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (data.status !== undefined && typeof data.status !== 'string') {
    errors.push('项目 status 必须为有效字符串');
  }
  if (data.url !== undefined && typeof data.url !== 'string') {
    errors.push('项目 url 必须为有效字符串');
  }
  if (data.resources !== undefined && !Array.isArray(data.resources)) {
    errors.push('项目 resources 必须为资源数组');
  }
  return { valid: errors.length === 0, errors };
}

export function resolveContentGroup(type: string): ContentGroup {
  return CONTENT_TYPE_TO_GROUP[type] ?? 'article';
}

export interface ContentLedgerEntry {
  slug: string;
  title: string;
  type: string;
  group: ContentGroup;
  stage: ContentStage;
  visibility: ContentVisibility;
  missing: PublishedPostRequiredField[];
  dirty: boolean;
  series?: string;
  seriesOrder?: number | null;
  translations?: Partial<Record<SecondaryLocale, ContentTranslationStatus>>;
  publication: {
    currentPublicHash: string | null;
    publishedHash: string | null;
    verifiedAt: string | null;
    indexedHash: string | null;
    latestAttemptStage: ContentReleaseStage | null;
  };
  updatedAt: string;
}

export interface ContentLedger {
  items: ContentLedgerEntry[];
  generatedAt: string;
  gitAvailable: boolean;
  publicationAvailable: boolean;
}
