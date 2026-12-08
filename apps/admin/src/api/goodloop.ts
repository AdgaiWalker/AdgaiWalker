import { useQuery } from "@tanstack/react-query";
import {
  buildGoodloopDocUrl,
  GOODLOOP_DEFAULT_SITE_URL,
  isGoodloopInProgressState,
  listGoodloopContainers,
  parseGoodloopSource,
  type GoodloopChildNode,
  type GoodloopContainerSummary,
  type GoodloopInsertPosition,
  type GoodloopMovePosition,
  type GoodloopMoveRequest,
  type GoodloopMutationResponse,
  type GoodloopPageRef,
  type GoodloopPublishPreviewRequest,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopPublishRequest,
  type GoodloopPublishState,
  type GoodloopPublishTarget,
  type GoodloopReferencedAnchor,
  type GoodloopRemoveRequest,
  type GoodloopResolvedWikiLink,
  type GoodloopSlugLocation,
  type GoodloopStatusItemResponse,
  type GoodloopStatusMapResponse,
  type GoodloopTree,
  type GoodloopTreePageSummary,
  type GoodloopTreeResponse,
  type GoodloopUnresolvedWikiLink,
} from "@walker/shared";
import { ApiError, requestJson, REQUEST_TIMEOUTS } from "./http";
import { useAdminMutation } from "./session";

export {
  buildGoodloopDocUrl,
  GOODLOOP_DEFAULT_SITE_URL,
  isGoodloopInProgressState,
  listGoodloopContainers,
  parseGoodloopSource,
  type GoodloopChildNode,
  type GoodloopContainerSummary,
  type GoodloopInsertPosition,
  type GoodloopMovePosition,
  type GoodloopMoveRequest,
  type GoodloopMutationResponse,
  type GoodloopPageRef,
  type GoodloopPublishPreviewRequest,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopPublishRequest,
  type GoodloopPublishState,
  type GoodloopPublishTarget,
  type GoodloopReferencedAnchor,
  type GoodloopRemoveRequest,
  type GoodloopResolvedWikiLink,
  type GoodloopSlugLocation,
  type GoodloopStatusItemResponse,
  type GoodloopStatusMapResponse,
  type GoodloopTree,
  type GoodloopTreePageSummary,
  type GoodloopTreeResponse,
  type GoodloopUnresolvedWikiLink,
};

export const GOODLOOP_API_ROUTES = {
  tree: "/admin/goodloop/tree",
  status: "/admin/goodloop/status",
  statusBySlug: (slug: string) => `/admin/goodloop/status/${encodeURIComponent(slug)}`,
  publishPreview: "/admin/goodloop/publish/preview",
  publish: "/admin/goodloop/publish",
  move: "/admin/goodloop/move",
  remove: "/admin/goodloop/remove",
  reconcile: (key: string) => `/admin/goodloop/reconcile/${encodeURIComponent(key)}`,
} as const;

export function isGoodloopRecordInFlight(record: GoodloopPublishRecord | null | undefined): boolean {
  return Boolean(record && isGoodloopInProgressState(record.state));
}

function assertExplicitConfirm(confirm: unknown, actionLabel: string): asserts confirm is true {
  if (confirm !== true) {
    throw new ApiError("confirm-required", `${actionLabel}需要显式确认`, 400);
  }
}

export function fetchGoodloopTree(options?: {
  signal?: AbortSignal;
  backgroundPoll?: boolean;
}): Promise<GoodloopTreeResponse> {
  return requestJson<GoodloopTreeResponse>(GOODLOOP_API_ROUTES.tree, {
    signal: options?.signal,
    backgroundPoll: options?.backgroundPoll,
    timeoutMs: REQUEST_TIMEOUTS.read,
  });
}

export function fetchGoodloopStatus(options?: {
  signal?: AbortSignal;
  backgroundPoll?: boolean;
}): Promise<GoodloopStatusMapResponse> {
  return requestJson<GoodloopStatusMapResponse>(GOODLOOP_API_ROUTES.status, {
    signal: options?.signal,
    backgroundPoll: options?.backgroundPoll,
    timeoutMs: REQUEST_TIMEOUTS.read,
  });
}

export function fetchGoodloopSlugStatus(
  slug: string,
  options?: { signal?: AbortSignal; backgroundPoll?: boolean },
): Promise<GoodloopStatusItemResponse> {
  return requestJson<GoodloopStatusItemResponse>(GOODLOOP_API_ROUTES.statusBySlug(slug), {
    signal: options?.signal,
    backgroundPoll: options?.backgroundPoll,
    timeoutMs: REQUEST_TIMEOUTS.read,
  });
}

export function previewGoodloopPublish(
  body: GoodloopPublishPreviewRequest,
  options?: { signal?: AbortSignal },
): Promise<GoodloopPublishPreviewResponse> {
  return requestJson<GoodloopPublishPreviewResponse>(GOODLOOP_API_ROUTES.publishPreview, {
    method: "POST",
    body,
    signal: options?.signal,
    timeoutMs: REQUEST_TIMEOUTS.write,
  });
}

export function publishToGoodloop(
  body: GoodloopPublishRequest,
  options?: { signal?: AbortSignal },
): Promise<GoodloopMutationResponse> {
  assertExplicitConfirm(body.confirm, "发到 Goodloop");
  return requestJson<GoodloopMutationResponse>(GOODLOOP_API_ROUTES.publish, {
    method: "POST",
    body,
    signal: options?.signal,
    timeoutMs: REQUEST_TIMEOUTS.sync,
  });
}

export function moveGoodloopPage(
  body: GoodloopMoveRequest,
  options?: { signal?: AbortSignal },
): Promise<GoodloopMutationResponse> {
  assertExplicitConfirm(body.confirm, "调整 Goodloop 位置");
  return requestJson<GoodloopMutationResponse>(GOODLOOP_API_ROUTES.move, {
    method: "POST",
    body,
    signal: options?.signal,
    timeoutMs: REQUEST_TIMEOUTS.sync,
  });
}

export function removeGoodloopPage(
  body: GoodloopRemoveRequest,
  options?: { signal?: AbortSignal },
): Promise<GoodloopMutationResponse> {
  assertExplicitConfirm(body.confirm, "移出 Goodloop");
  return requestJson<GoodloopMutationResponse>(GOODLOOP_API_ROUTES.remove, {
    method: "POST",
    body,
    signal: options?.signal,
    timeoutMs: REQUEST_TIMEOUTS.sync,
  });
}

export function reconcileGoodloopPage(
  key: string,
  options?: { signal?: AbortSignal },
): Promise<GoodloopMutationResponse> {
  return requestJson<GoodloopMutationResponse>(GOODLOOP_API_ROUTES.reconcile(key), {
    method: "POST",
    signal: options?.signal,
    timeoutMs: REQUEST_TIMEOUTS.write,
  });
}

export function useGoodloopTree(options?: { enabled?: boolean; refetchInterval?: number | false }) {
  return useQuery({
    queryKey: ["goodloop-tree"],
    enabled: options?.enabled !== false,
    refetchInterval: options?.refetchInterval,
    queryFn: ({ signal }) => fetchGoodloopTree({ signal, backgroundPoll: true }),
  });
}

export function usePublishToGoodloop() {
  return useAdminMutation((body: GoodloopPublishRequest) => publishToGoodloop(body), {
    invalidate: () => [["goodloop-tree"]],
  });
}

export function useMoveGoodloopPage() {
  return useAdminMutation((body: GoodloopMoveRequest) => moveGoodloopPage(body), {
    invalidate: () => [["goodloop-tree"]],
  });
}

export function useRemoveGoodloopPage() {
  return useAdminMutation((body: GoodloopRemoveRequest) => removeGoodloopPage(body), {
    invalidate: () => [["goodloop-tree"]],
  });
}

export function useReconcileGoodloopPage() {
  return useAdminMutation((key: string) => reconcileGoodloopPage(key), {
    invalidate: () => [["goodloop-tree"]],
  });
}
