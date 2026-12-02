import {
  Inject,
  Injectable,
  Optional } from '@nestjs/common';
import type { AgentAction,
  ResourceScope } from '@walker/shared';
import { FsSiteContentIndex } from './fs-site-content-index';
import { FsContentFileRepository } from './fs-content-file.repository';
import type { ExecutionObjectPolicyPort } from '../ports/execution-object-policy.port';

@Injectable()
export class ExecutionObjectPolicy implements ExecutionObjectPolicyPort {
  constructor(
    @Inject(FsSiteContentIndex) private readonly content: FsSiteContentIndex,
    @Optional() @Inject(FsContentFileRepository) private readonly files?: FsContentFileRepository,
  ) {}

  async actions(kind: ResourceScope['kind'], id: string, agentId: string): Promise<readonly AgentAction[]> {
    if (kind === 'agent') return id === agentId ? ['agent:run'] : [];
    if (kind === 'content') {
      const citable = await this.content.loadCitable().catch(() => []);
      if (citable.some((row) => row.slug === id)) return ['agent:run', 'content:read'];
      const file = await this.files?.get(id).catch(() => null);
      if (file) return ['agent:run', 'content:read'];
    }
    return [];
  }
}
