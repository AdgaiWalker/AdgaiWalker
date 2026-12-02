/** 公开位置注册表与内容可用性判定。 */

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
