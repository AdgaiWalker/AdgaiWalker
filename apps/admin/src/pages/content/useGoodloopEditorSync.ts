import { useCallback, useEffect, useState } from "react";
import {
  GOODLOOP_DEFAULT_SITE_URL,
  type GoodloopContainerSummary,
  type GoodloopPublishPreviewResponse,
  type GoodloopPublishRecord,
  type GoodloopPublishRequest,
  type GoodloopPublishTarget,
  type GoodloopSlugLocation,
  type GoodloopTreePageSummary,
} from "@walker/shared/goodloop";
import {
  isGoodloopRecordInFlight,
  previewGoodloopPublish,
  useGoodloopTree,
  usePublishToGoodloop,
  useReconcileGoodloopPage,
} from "../../api/goodloop";

const GOODLOOP_POLL_INTERVAL_MS = 5_000;
const EMPTY_CONTAINERS: GoodloopContainerSummary[] = [];
const EMPTY_PAGES: GoodloopTreePageSummary[] = [];
const EMPTY_TITLES: Record<string, string> = {};

export interface GoodloopEditorController {
  enabled: boolean;
  goodloopOrigin: string;
  containers: GoodloopContainerSummary[];
  pages: GoodloopTreePageSummary[];
  pageTitles: Record<string, string>;
  location: GoodloopSlugLocation | null;
  record: GoodloopPublishRecord | null;
  inFlight: boolean;
  showLiveConfirm: boolean;
  dialogOpen: boolean;
  submitting: boolean;
  reconciling: boolean;
  dialogError: string | null;
  actionError: string | null;
  openDialog: () => void;
  closeDialog: () => void;
  requestPreview: (target: GoodloopPublishTarget, signal: AbortSignal) => Promise<GoodloopPublishPreviewResponse>;
  confirmPublish: (payload: GoodloopPublishRequest) => Promise<void>;
  updateExisting: () => Promise<void>;
  reconcile: () => Promise<void>;
}

/**
 * 文章编辑页 Goodloop 发布控制器（直引 @walker/shared SSOT）：
 * - 草稿/私密/已公开文章均可独立发到 Goodloop
 * - 已在 Goodloop 的文章支持在「更新」时顺带更新 Goodloop 页面
 * - 推送后按退避节奏轮询核对 goodloop.si/start/<doc>，超时可重试
 */
export function useGoodloopEditorSync(
  slug: string,
  options?: { ensureSaved?: () => Promise<boolean> },
): GoodloopEditorController {
  const [pollActive, setPollActive] = useState(false);
  const [trackedPublish, setTrackedPublish] = useState(false);
  const [optimisticRecord, setOptimisticRecord] = useState<GoodloopPublishRecord | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const treeQuery = useGoodloopTree({
    refetchInterval: pollActive ? GOODLOOP_POLL_INTERVAL_MS : false,
  });
  const publishMutation = usePublishToGoodloop();
  const reconcileMutation = useReconcileGoodloopPage();

  const enabled = Boolean(!treeQuery.isError && treeQuery.data?.enabled);
  const goodloopOrigin = treeQuery.data?.goodloopOrigin ?? GOODLOOP_DEFAULT_SITE_URL;
  const containers = treeQuery.data?.containers ?? EMPTY_CONTAINERS;
  const pages = treeQuery.data?.pages ?? EMPTY_PAGES;
  const pageTitles = treeQuery.data?.pageTitles ?? EMPTY_TITLES;
  const location = treeQuery.data?.locationsBySlug?.[slug] ?? null;

  const serverRecord =
    (location ? treeQuery.data?.recordsByDoc?.[location.doc] : undefined) ??
    treeQuery.data?.recordsBySlug?.[slug] ??
    null;

  useEffect(() => {
    if (serverRecord) setOptimisticRecord(null);
  }, [serverRecord]);

  const record = optimisticRecord ?? serverRecord;
  const inFlight = isGoodloopRecordInFlight(record);

  useEffect(() => {
    setPollActive(enabled && inFlight);
  }, [enabled, inFlight]);

  const openDialog = useCallback(() => {
    setDialogError(null);
    setActionError(null);
    setDialogOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    setDialogError(null);
  }, []);

  const requestPreview = useCallback(
    async (target: GoodloopPublishTarget, signal: AbortSignal): Promise<GoodloopPublishPreviewResponse> => {
      return previewGoodloopPublish({ slug, target }, { signal });
    },
    [slug],
  );

  const confirmPublish = useCallback(
    async (payload: GoodloopPublishRequest) => {
      setDialogError(null);
      setActionError(null);
      try {
        if (options?.ensureSaved) {
          const saved = await options.ensureSaved();
          if (!saved) {
            setDialogError("请先解决当前文章保存问题后再发到 Goodloop");
            return;
          }
        }
        const res = await publishMutation.mutateAsync(payload);
        setOptimisticRecord(res.record);
        setTrackedPublish(true);
        setDialogOpen(false);
        void treeQuery.refetch();
      } catch (err) {
        setDialogError(err instanceof Error ? err.message : "发布到 Goodloop 失败");
      }
    },
    [options, publishMutation, treeQuery],
  );

  const updateExisting = useCallback(async () => {
    if (!enabled || !location) return;
    setActionError(null);
    try {
      const res = await publishMutation.mutateAsync({
        slug,
        target: { mode: "replace", doc: location.doc },
        confirm: true,
      });
      setOptimisticRecord(res.record);
      setTrackedPublish(true);
      void treeQuery.refetch();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "顺带更新 Goodloop 失败");
    }
  }, [enabled, location, publishMutation, slug, treeQuery]);

  const reconcile = useCallback(async () => {
    const key = record?.doc || location?.doc || slug;
    setActionError(null);
    try {
      const res = await reconcileMutation.mutateAsync(key);
      setOptimisticRecord(res.record);
      setTrackedPublish(true);
      void treeQuery.refetch();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "核对 Goodloop 状态失败");
    }
  }, [location?.doc, reconcileMutation, record?.doc, slug, treeQuery]);

  return {
    enabled,
    goodloopOrigin,
    containers,
    pages,
    pageTitles,
    location,
    record,
    inFlight,
    showLiveConfirm: trackedPublish && record?.state === "LIVE",
    dialogOpen,
    submitting: publishMutation.isPending,
    reconciling: reconcileMutation.isPending,
    dialogError,
    actionError,
    openDialog,
    closeDialog,
    requestPreview,
    confirmPublish,
    updateExisting,
    reconcile,
  };
}
