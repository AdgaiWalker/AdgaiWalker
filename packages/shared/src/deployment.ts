/** 位置绑定（V04/V05）：公开位置的 Agent 部署视图与输入。成员钉住不可变修订。 */
import { isRecord } from './guards.js';

export type DeploymentMemberView = {
  id: string;
  agentRevisionId: string;
  agentId: string;
  revision: number;
  isDefault: boolean;
};

export type DeploymentView = {
  id: string;
  placementKey: string;
  scopeKind: string;
  scopeSlug: string;
  /** 每次保存/启用变更递增；更新按它做 CAS */
  generation: number;
  enabled: boolean;
  members: DeploymentMemberView[];
  updatedAt: string;
};

/** 公开位置清单；不含 prompt、凭据或修订原始配置。 */
export type PublicPlacementManifest = {
  placementKey: string;
  scopeSlug: string;
  label: string;
  available: boolean;
  aiEnabled: boolean;
  generation: number | null;
  defaultMemberKey: string | null;
  members: Array<{ key: string; name: string; revision: number; isDefault: boolean }>;
};

export type DeploymentMemberInput = { agentRevisionId: string; isDefault: boolean };

/** 服务端登记的位置清单；未登记的位置一律拒绝。 */
export const REGISTERED_PLACEMENTS = [
  { key: 'post-detail', scopeKind: 'post', label: '文章详情' },
  { key: 'site-search', scopeKind: 'site', label: '全站检索问答' },
] as const;
export type RegisteredPlacement = (typeof REGISTERED_PLACEMENTS)[number];

export function findPlacement(key: string): RegisteredPlacement | null {
  return REGISTERED_PLACEMENTS.find((placement) => placement.key === key) ?? null;
}

/** 该公开位置在未显式配置 Deployment 时是否允许回落站内默认助手。 */
export function supportsDefaultPublicRunner(placementKey: string): boolean {
  return placementKey === 'post-detail' || placementKey === 'site-search';
}

/** 文章位置只读该文已核验公开快照；全站检索问答要求公开快照非空。 */
export function placementContentAvailable(
  placementKey: string,
  scopeSlug: string,
  citableSlugs: readonly string[],
): boolean {
  if (placementKey === 'post-detail') return citableSlugs.includes(scopeSlug);
  if (placementKey === 'site-search') return scopeSlug === 'site-public' && citableSlugs.length > 0;
  return false;
}

export type DeploymentSaveInput = {
  placementKey: string;
  scopeSlug: string;
  members: DeploymentMemberInput[];
  expectedGeneration: number | null;
  deploymentId: string | null;
};

/** 严格解析保存请求：未知字段拒绝，默认成员数量交给仓储复核。 */
export function parseDeploymentSave(body: unknown): DeploymentSaveInput | null {
  if (!isRecord(body)) return null;
  const allowed = new Set(['placementKey', 'scopeSlug', 'members', 'expectedGeneration', 'deploymentId']);
  if (Object.keys(body).some((key) => !allowed.has(key))) return null;
  if (typeof body.placementKey !== 'string' || !findPlacement(body.placementKey)) return null;
  if (typeof body.scopeSlug !== 'string' || body.scopeSlug.trim() === '') return null;
  if (!Array.isArray(body.members) || body.members.length === 0) return null;
  const members: DeploymentMemberInput[] = [];
  for (const member of body.members) {
    if (!isRecord(member) || typeof member.agentRevisionId !== 'string' || member.agentRevisionId.trim() === '') return null;
    if (typeof member.isDefault !== 'boolean') return null;
    members.push({ agentRevisionId: member.agentRevisionId, isDefault: member.isDefault });
  }
  if (body.expectedGeneration !== null && (typeof body.expectedGeneration !== 'number' || !Number.isInteger(body.expectedGeneration) || body.expectedGeneration < 1)) return null;
  if (body.deploymentId !== undefined && body.deploymentId !== null && typeof body.deploymentId !== 'string') return null;
  return {
    placementKey: body.placementKey,
    scopeSlug: body.scopeSlug.trim(),
    members,
    expectedGeneration: body.expectedGeneration as number | null,
    deploymentId: typeof body.deploymentId === 'string' && body.deploymentId.trim() !== '' ? body.deploymentId : null,
  };
}

/** 解析启用/禁用/回退请求里的 generation CAS 字段。 */
export function parseGeneration(body: unknown): number | null {
  if (!isRecord(body) || typeof body.expectedGeneration !== 'number' || !Number.isInteger(body.expectedGeneration)) return null;
  return body.expectedGeneration;
}
