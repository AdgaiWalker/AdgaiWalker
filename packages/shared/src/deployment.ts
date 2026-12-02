/**
 * 位置绑定（V04/V05）与部署就绪门禁（公开位置 / 内存余量）。
 */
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
  generation: number;
  enabled: boolean;
  members: DeploymentMemberView[];
  updatedAt: string;
};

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

export const REGISTERED_PLACEMENTS = [
  { key: 'post-detail', scopeKind: 'post', label: '文章详情' },
  { key: 'site-search', scopeKind: 'site', label: '全站检索问答' },
] as const;
export type RegisteredPlacement = (typeof REGISTERED_PLACEMENTS)[number];

export function findPlacement(key: string): RegisteredPlacement | null {
  return REGISTERED_PLACEMENTS.find((placement) => placement.key === key) ?? null;
}

export function supportsDefaultPublicRunner(placementKey: string): boolean {
  return placementKey === 'post-detail' || placementKey === 'site-search';
}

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

export function parseGeneration(body: unknown): number | null {
  if (!isRecord(body) || typeof body.expectedGeneration !== 'number' || !Number.isInteger(body.expectedGeneration)) return null;
  return body.expectedGeneration;
}

export const PUBLIC_READINESS_GATE_KEYS = [
  'verifiedSnapshot',
  'memberPermissions',
  'runtimeIsolation',
  'logRetention',
  'deletionRecovery',
  'publicRoutes',
  'resourceHeadroom',
] as const;

export type PublicReadinessGateKey = (typeof PUBLIC_READINESS_GATE_KEYS)[number];

export type PublicReadinessGate = {
  key: PublicReadinessGateKey;
  state: 'ready' | 'blocked';
  reason: string;
  details: string[];
};

export type PublicDeploymentReadiness = {
  deploymentId: string;
  placementKey: string;
  scopeSlug: string;
  enabled: boolean;
  checkedAt: string;
  canEnable: boolean;
  gates: PublicReadinessGate[];
};

export const DEFAULT_MIN_FREE_MEMORY_MB = 512;

export function resolveMinFreeMemoryMb(env?: Record<string, string | undefined>): number {
  const source = env ?? (typeof process !== 'undefined' && process.env ? process.env : {});
  const raw = source.WALKER_MEMORY_HEADROOM_MB;
  if (raw === undefined || raw === '') return DEFAULT_MIN_FREE_MEMORY_MB;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_MIN_FREE_MEMORY_MB;
}

export function memoryHeadroomOk(
  freeBytes: number,
  minBytes: number = DEFAULT_MIN_FREE_MEMORY_MB * 1024 * 1024,
): { ok: true; freeBytes: number; minBytes: number } | { ok: false; freeBytes: number; minBytes: number; reason: string } {
  if (freeBytes >= minBytes) return { ok: true, freeBytes, minBytes };
  const freeMb = Math.floor(freeBytes / (1024 * 1024));
  const minMb = Math.floor(minBytes / (1024 * 1024));
  return { ok: false, freeBytes, minBytes, reason: `可用内存余量 ${freeMb}MB 低于要求 ${minMb}MB，已阻止该能力上线` };
}
