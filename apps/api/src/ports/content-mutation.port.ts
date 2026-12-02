import type { ContentFileDetail } from '../adapters/fs-content-file.repository';

export const CONTENT_MUTATION_SERVICE = Symbol('CONTENT_MUTATION_SERVICE');

export interface ContentMutationPort {
  saveManual(input: {
    slug: string;
    raw: string;
    expectedHash: string | null;
    actor: string;
    requestId: string;
  }): Promise<ContentFileDetail>;
}
