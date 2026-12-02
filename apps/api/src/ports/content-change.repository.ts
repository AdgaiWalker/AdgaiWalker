import type { ContentChange } from '@walker/shared';

export const CONTENT_CHANGE_REPOSITORY = Symbol('CONTENT_CHANGE_REPOSITORY');

export interface EnsureAppliedContentChangeInput {
  slug: string;
  baseHash: string;
  targetHash: string;
  grantId?: string;
  actor?: string;
}

export interface ContentChangeRepositoryPort {
  findById(id: string): Promise<ContentChange | null>;
  ensureApplied(input: EnsureAppliedContentChangeInput): Promise<ContentChange>;
}
