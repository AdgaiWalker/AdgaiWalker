import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { buildSocialCopyText, extractSummaryFromRaw } from "@walker/shared/content";
import type { OpsContentDetail } from "@walker/shared/ops";
import { ApiError } from "../../api/http";
import {
  downloadTextFile, exportAdminContent, fetchContentDetail, useCancelContentRelease, useContentVersion,
  useContentVersionHistory, useDeleteContent, useLatestContentRelease, usePrepareContentRelease,
  useReconcileContentRelease, useRecordSocialShare, useSaveContent, useTriggerContentRelease, useVerifyContentRelease,
} from "../../api/queries";
import { trackAdminUiEvent } from "../../api/telemetry";
import { promoteDraftForPublish, togglePrivacyMode } from "../../shared/frontmatter-workflows";
import { ADMIN_ROUTES as R } from "../../shared/routes";
import { resolveReleaseStripView } from "./ContentEditorHeader";
import { useGoodloopEditorSync } from "./useGoodloopEditorSync";

const RELEASE_POLL_INTERVAL_MS = 5_000;
const VERIFYING_FRESH_WINDOW_MS = 10 * 60_000;
const COPY_FEEDBACK_MS = 2_000;

export function useContentDetailActions(options: {
  item: OpsContentDetail;
  draft: string;
  savedRaw: string;
  baseHash: string;
  rawYamlMode: boolean;
  parsed: { hasFrontmatter: boolean; visibility: "public" | "draft" | "private" };
  displayTitle: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  setSavedRaw: React.Dispatch<React.SetStateAction<string>>;
  setBaseHash: React.Dispatch<React.SetStateAction<string>>;
}) {
  const { item, draft, savedRaw, baseHash, rawYamlMode, parsed, displayTitle, setDraft, setSavedRaw, setBaseHash } = options;
  const navigate = useNavigate();
  const saveMutation = useSaveContent();
  const deleteMutation = useDeleteContent();
  const prepareMutation = usePrepareContentRelease();
  const triggerMutation = useTriggerContentRelease();
  const verifyMutation = useVerifyContentRelease();
  const reconcileMutation = useReconcileContentRelease();
  const cancelMutation = useCancelContentRelease();
  const recordShareMutation = useRecordSocialShare(item.slug);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [conflict, setConflict] = useState<{ remoteRaw: string; remoteHash: string } | null>(null);
  const [publishedReleaseId, setPublishedReleaseId] = useState<string | null>(null);
  const [pollActive, setPollActive] = useState(false);

  const latestRelease = useLatestContentRelease(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const versionQuery = useContentVersion(item.slug, { refetchInterval: pollActive ? RELEASE_POLL_INTERVAL_MS : false });
  const historyQuery = useContentVersionHistory(item.slug);
  const ensureSavedRef = useRef<() => Promise<boolean>>(async () => true);
  const goodloop = useGoodloopEditorSync(item.slug, {
    ensureSaved: () => ensureSavedRef.current(),
  });

  const release = latestRelease.data;
  const stage = release?.stage;
  const isDirty = draft !== savedRaw;
  const isGitBusy = stage === "COMMITTING" || stage === "PUSHED";
  const verifyingFresh = stage === "VERIFYING" && Boolean(release?.updatedAt) && Date.now() - Date.parse(release!.updatedAt) < VERIFYING_FRESH_WINDOW_MS;
  const isStaleVerifying = stage === "VERIFYING" && !verifyingFresh;
  const isReleaseInFlight = isGitBusy || (verifyingFresh && !isDirty);
  const trackingNewRelease = Boolean(publishedReleaseId && (release?.id !== publishedReleaseId || (stage !== "PUBLISHED" && stage !== "FAILED")));

  useEffect(() => { setPollActive(isGitBusy || verifyingFresh || trackingNewRelease); }, [isGitBusy, verifyingFresh, trackingNewRelease]);

  const releaseStartMs = (() => {
    const ts = Date.parse(release?.updatedAt ?? release?.createdAt ?? "");
    return Number.isFinite(ts) ? ts : Date.now();
  })();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isReleaseInFlight) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isReleaseInFlight]);
  const elapsedSec = isReleaseInFlight ? Math.max(0, Math.floor((nowMs - releaseStartMs) / 1_000)) : 0;

  const curPub = versionQuery.data?.currentPublicHash ?? null;
  const isTrackedOnSite = Boolean(versionQuery.data?.publishedHash || versionQuery.data?.indexedHash);
  const isLive = Boolean(curPub && (versionQuery.data?.publishedHash === curPub || versionQuery.data?.indexedHash === curPub)) && !isDirty && !isGitBusy;
  const versionCount = historyQuery.data?.versions?.length ?? 0;

  const performSave = async (applySystemMeta: (raw: string) => string, overrideHash?: string, rawOverride?: string): Promise<boolean> => {
    const baseRaw = rawOverride ?? draft;
    const nextRaw = rawOverride || rawYamlMode || !parsed.hasFrontmatter ? baseRaw : applySystemMeta(baseRaw);
    setErrorMessage(null);
    setStatusMessage(null);
    if (item.type === "project") {
      const fm = nextRaw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      const st = fm.match(/^status:\s*(.*)$/m);
      if (st && !st[1].trim()) {
        setErrorMessage("项目字段校验失败：status 不能为空");
        return false;
      }
    }
    const t0 = Date.now();
    try {
      const updated = await saveMutation.mutateAsync({ slug: item.slug, raw: nextRaw, expectedHash: overrideHash ?? (baseHash || null) });
      setSavedRaw(updated.raw);
      setDraft(updated.raw);
      setBaseHash(updated.hash || "");
      setConflict(null);
      setStatusMessage("已保存");
      trackAdminUiEvent("editor.save_completed", { durationMs: Date.now() - t0, conflict: false });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 409) {
        trackAdminUiEvent("editor.save_completed", { durationMs: Date.now() - t0, conflict: true });
        try {
          const latest = await fetchContentDetail(item.slug);
          setConflict({ remoteRaw: latest.raw, remoteHash: latest.hash || "" });
        } catch {
          setErrorMessage("文件已被外部更新，请刷新后再试");
        }
        return false;
      }
      setErrorMessage(err instanceof Error ? err.message : "保存失败");
      return false;
    }
  };

  const dispatchPublish = async (
    applySystemMeta: (raw: string) => string,
    milestoneNote?: string,
    publishOptions?: { alsoUpdateGoodloop?: boolean },
  ) => {
    trackAdminUiEvent("publish.flow_started", { slug: item.slug, dirty: isDirty });
    if (parsed.visibility === "private") {
      setErrorMessage("当前为私密文章，请先在更多操作中转为公开");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
      return;
    }
    setPublishing(true);
    setErrorMessage(null);
    const t0 = Date.now();
    try {
      const promoted = promoteDraftForPublish(draft, item.slug, undefined, undefined, { bumpUpdated: Boolean(milestoneNote) });
      if (promoted.changed || isDirty) {
        const ok = await performSave(applySystemMeta, undefined, promoted.raw);
        if (!ok) {
          trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
          return;
        }
      }
      const prepared = await prepareMutation.mutateAsync({
        slug: item.slug,
        requestKey: `pub-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        ...(milestoneNote ? { versionNote: milestoneNote, createVersionTag: true } : {}),
      });
      if (prepared.stage === "PREPARED") {
        await triggerMutation.mutateAsync({ slug: item.slug, releaseId: prepared.id });
        setStatusMessage("已推送，等待线上确证…");
      } else {
        setStatusMessage("发布单进行中，等待线上确证…");
      }
      setPublishedReleaseId(prepared.id);
      trackAdminUiEvent("publish.flow_completed", { slug: item.slug, durationMs: Date.now() - t0 });
      void latestRelease.refetch();
      void versionQuery.refetch();
      void historyQuery.refetch();
      if (publishOptions?.alsoUpdateGoodloop && goodloop.location) {
        await goodloop.updateExisting();
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发布失败");
      trackAdminUiEvent("publish.flow_abandoned", { slug: item.slug, reason: "error" });
    } finally {
      setPublishing(false);
    }
  };

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(buildSocialCopyText({ title: displayTitle, slug: item.slug, summary: extractSummaryFromRaw(draft) }));
      setCopiedShare(true);
      setStatusMessage("已复制分享文案");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => { copyTimerRef.current = null; setCopiedShare(false); }, COPY_FEEDBACK_MS);
      void recordShareMutation.mutateAsync({ channel: "copy", angle: "overview" }).catch(() => undefined);
    } catch {
      setErrorMessage("复制失败，请手动复制链接");
    }
  };

  const runAction = async (fallback: string, fn: () => Promise<void>) => {
    setErrorMessage(null);
    try { await fn(); } catch (err) { setErrorMessage(err instanceof Error ? err.message : fallback); }
  };

  const handleCheckRelease = () => release && runAction("核对发布状态失败", async () => {
    setStatusMessage(null);
    if (stage === "UNKNOWN") setStatusMessage((await reconcileMutation.mutateAsync(release.id)).details);
    else {
      const res = await verifyMutation.mutateAsync(release.id);
      setStatusMessage(res.verified ? "线上版本已确证发布" : `线上暂未检测到该版本（${res.reason ?? "待部署或已被新提交覆盖"}）`);
    }
    void latestRelease.refetch();
    void versionQuery.refetch();
    void historyQuery.refetch();
  });

  const handleCancelRelease = () => release && runAction("取消发布单失败", async () => {
    setStatusMessage((await cancelMutation.mutateAsync(release.id)).message);
    void latestRelease.refetch();
  });

  const handleExportMarkdown = () => runAction("导出失败", async () => {
    const res = await exportAdminContent(item.slug);
    if ("raw" in res) {
      downloadTextFile(`${res.slug}${res.ext || ".md"}`, res.raw, "text/markdown;charset=utf-8");
      setStatusMessage("已导出 Markdown 文件");
    }
  });

  const handleDiscardDraft = () => runAction("恢复线上版本失败", async () => {
    try {
      const res = await deleteMutation.mutateAsync({ slug: item.slug, mode: "discard-draft" });
      const fresh = await fetchContentDetail(item.slug);
      setDraft(fresh.raw);
      setSavedRaw(fresh.raw);
      setBaseHash(fresh.hash || "");
      setPublishedReleaseId(null);
      setStatusMessage(res.message);
      void versionQuery.refetch();
    } finally {
      setDiscardOpen(false);
    }
  });

  const handleDelete = () => runAction("删除失败", async () => {
    try {
      navigate(R.content, { replace: true, state: { notice: (await deleteMutation.mutateAsync({ slug: item.slug })).message } });
    } finally {
      setDeleteOpen(false);
    }
  });

  const showPublishedConfirm = Boolean(publishedReleaseId && release?.id === publishedReleaseId && stage === "PUBLISHED") && !isDirty && !isGitBusy;
  const strip = resolveReleaseStripView({
    errorMessage, statusMessage, stage, errorCode: release?.errorCode, isDirty, isGitBusy, verifyingFresh, isStaleVerifying, showPublishedConfirm, elapsedSec,
  });

  return {
    release, stage, isDirty, isLive, isTrackedOnSite, isReleaseInFlight, isStaleVerifying, elapsedSec,
    versionCount, publishing, deleteOpen, setDeleteOpen, discardOpen, setDiscardOpen, copiedShare, conflict, setConflict, showPublishedConfirm, strip,
    goodloop,
    savingPending: saveMutation.isPending,
    deletePending: deleteMutation.isPending,
    reconcileOrVerifyPending: reconcileMutation.isPending || verifyMutation.isPending,
    cancelPending: cancelMutation.isPending,
    clearTransientFeedback: () => { setStatusMessage(null); setPublishedReleaseId(null); },
    setStatusMessage,
    togglePrivacy: () => { setDraft((p) => togglePrivacyMode(p)); setStatusMessage(null); setPublishedReleaseId(null); },
    onShareX: () => void recordShareMutation.mutateAsync({ channel: "x", angle: "overview" }).catch(() => undefined),
    performSave, dispatchPublish, handleCopyShare, handleCheckRelease, handleCancelRelease,
    handleExportMarkdown, handleDiscardDraft, handleDelete,
    bindEnsureSavedForGoodloop: (fn: () => Promise<boolean>) => { ensureSavedRef.current = fn; },
  };
}
