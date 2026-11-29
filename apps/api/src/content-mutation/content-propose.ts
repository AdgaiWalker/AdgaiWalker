import { randomUUID } from 'node:crypto';
import { grantAllows, type ContentChange } from '@walker/shared';
import { sha256Hex } from '../common/crypto';
import { ApiError, validationError } from '../common/http-error';
import type { AgentExecutionService } from '../execution/agent-execution.service';
import type { AgentRevisionRepositoryPort } from '../ports/agent-revision.repository';
import type { AuthorizationRepositoryPort } from '../ports/authorization.repository';
import type { CandidateFileRepositoryPort } from '../ports/candidate-file.repository';
import type { ContentChangeRepositoryPort } from '../ports/content-change.repository';
import type { ContentFileRepositoryPort } from '../ports/content-file.repository';
import type { ContentProposeInput } from '../ports/content-mutation.port';

export interface ContentProposeDeps {
  changes: ContentChangeRepositoryPort;
  files: ContentFileRepositoryPort;
  grants: AuthorizationRepositoryPort;
  agents: AgentRevisionRepositoryPort;
  execution: Pick<AgentExecutionService, 'accept' | 'awaitTerminal' | 'savedText'>;
  candidateFiles: CandidateFileRepositoryPort;
}

export function extractCandidateMarkdown(text: string): string {
  let cleaned = text.trim();
  const match = cleaned.match(/^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```$/);
  if (match) {
    cleaned = match[1].trim();
  }
  return cleaned;
}

/** 根据授权与 Agent 修订生成候选正文并写入不可变候选存储。 */
export async function proposeContentCandidate(
  deps: ContentProposeDeps,
  input: ContentProposeInput,
): Promise<ContentChange> {
  if (!input.slug || !input.agentId || !input.instruction || !input.grantId || !input.requestKey) {
    throw validationError('参数 slug, agentId, instruction, grantId, requestKey 均为必需');
  }

  const existing = await deps.changes.findByRequestKey(input.requestKey);
  if (existing) return existing;

  const doc = await deps.files.get(input.slug);
  if (!doc) throw new ApiError('content-not-found', 404, '内容不存在');
  const baseHash = doc.hash;

  const grant = await deps.grants.find(input.grantId);
  const allowed = grantAllows(grant, {
    origin: 'admin',
    principalType: 'owner',
    principalId: input.actor,
    agentId: input.agentId,
    action: 'content:propose',
    resourceKind: 'content',
    resourceId: input.slug,
    now: Date.now(),
  });
  if (!allowed) {
    throw new ApiError('grant-denied', 403, '授权无效、已过期或不包含 content:propose 权限');
  }

  const detail = await deps.agents.detail(input.agentId);
  const revision = detail?.revisions[0];
  if (!detail || detail.archivedAt || !revision) {
    throw new ApiError('agent-not-found', 404, '智能体不存在或未版本化');
  }

  const prompt = JSON.stringify({
    instruction: input.instruction,
    slug: input.slug,
    title: doc.title,
    baseRaw: doc.raw,
  });
  const sanitizedKey = input.requestKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const idempotencyKey = (sanitizedKey.length >= 8 ? sanitizedKey : `prop_${sanitizedKey}`).slice(0, 120);

  const runView = await deps.execution.accept({
    idempotencyKey,
    kind: 'file',
    agentRevisionId: revision.id,
    targetId: input.slug,
    input: prompt,
    grantId: grant!.id,
  });

  // 等待窗口跟随运行自己的 deadline（后台运行是 120 秒）。
  const run = await deps.execution.awaitTerminal(runView.id);
  if (!run || !run.success) {
    throw new ApiError(
      'candidate-generation-failed',
      500,
      `智能体运行未成功（状态：${run?.state ?? '未知'}${run?.stopReason ? `，原因：${run.stopReason}` : ''}）`,
    );
  }

  const candidateRaw = extractCandidateMarkdown(await deps.execution.savedText(run.runId, 100));
  if (!candidateRaw || !candidateRaw.startsWith('---')) {
    throw validationError('候选正文必须包含有效的 YAML frontmatter（以 --- 开头）');
  }

  const candidateHash = sha256Hex(candidateRaw);
  if (candidateHash === baseHash || candidateRaw.trim() === doc.raw.trim()) {
    throw new ApiError('candidate-unchanged', 422, '候选正文与基线版本完全一致，未产生有效变更');
  }

  const candidateId = `cand_${randomUUID().replaceAll('-', '')}`;
  const candidateRecord = await deps.candidateFiles.save(candidateId, candidateRaw);

  return deps.changes.createOnce({
    id: candidateId,
    target: { kind: 'content', slug: input.slug },
    baseHash,
    candidateHash: candidateRecord.hash,
    candidateRef: candidateRecord.candidateRef,
    sourceRunId: run.runId,
    requestKey: input.requestKey,
  });
}
