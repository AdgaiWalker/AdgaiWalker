import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminArticleVersionEntry,
  ContentBundle,
  ContentDeleteMode,
  ContentDeleteResult,
  ContentDraftBackupResult,
  ContentImportRequest,
  ContentImportResult,
  ContentLedger,
  ContentLedgerEntry,
  ContentRelease,
  ContentSocialStats,
  ContentSyncPullResult,
  ContentSyncStatus,
  ContentVersionSnapshot,
  OpsContentDetail,
  ReleaseCancelResult,
  ReleaseReconcileResult,
  ReleaseResult,
  ReleaseVerificationResult,
  SeriesMarkdownExport,
  SeriesMutationOp,
  SeriesMutationResult,
  SocialShareRecord,
  TextDiffSummary,
} from "@walker/shared";
import { ADMIN_API_ROUTES } from "@walker/shared";
import { ApiError, requestJson, REQUEST_TIMEOUTS } from "./http";

const enc = encodeURIComponent;

export function useContent(options?: { enabled?: boolean }) {
  return useQuery<{
    data: Array<ContentLedgerEntry & { id: string }>;
    total: number;
    generatedAt: string;
    gitAvailable: boolean;
    publicationAvailable: boolean;
  }>({
    queryKey: ["content"],
    enabled: options?.enabled !== false,
    queryFn: async ({ signal }) => {
      const res = await requestJson<ContentLedger>(ADMIN_API_ROUTES.contentLedger, { signal });
      if (!Array.isArray(res.items)) throw new ApiError("invalid-response", "内容数据格式不正确");
      return {
        data: res.items.map((item) => ({ ...item, id: item.slug })),
        total: res.items.length,
        generatedAt: res.generatedAt,
        gitAvailable: res.gitAvailable,
        publicationAvailable: res.publicationAvailable,
      };
    },
  });
}

export function useContentDetail(slug: string) {
  return useQuery<{ data: OpsContentDetail & { id: string } }>({
    queryKey: ["content-detail", slug],
    enabled: Boolean(slug),
    queryFn: async ({ signal }) => {
      const data = await requestJson<OpsContentDetail>(ADMIN_API_ROUTES.contentDetail(slug), { signal });
      return { data: { ...data, id: data.slug } };
    },
  });
}

export function fetchContentDetail(slug: string): Promise<OpsContentDetail> {
  return requestJson<OpsContentDetail>(ADMIN_API_ROUTES.contentDetail(slug), { timeoutMs: REQUEST_TIMEOUTS.read });
}

export function useSaveContent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, raw, expectedHash }: { slug: string; raw: string; expectedHash: string | null }) =>
      requestJson<OpsContentDetail>(ADMIN_API_ROUTES.contentDetail(slug), {
        method: "PUT",
        body: { raw, expectedHash },
        timeoutMs: REQUEST_TIMEOUTS.write,
      }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ["content"] });
      void qc.invalidateQueries({ queryKey: ["content-detail", vars.slug] });
      void qc.invalidateQueries({ queryKey: ["content-sync-status"] });
    },
  });
}

export function useDeleteContent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, mode }: { slug: string; mode?: ContentDeleteMode }) =>
      requestJson<ContentDeleteResult>(`${ADMIN_API_ROUTES.contentDetail(slug)}${mode ? `?mode=${enc(mode)}` : ""}`, {
        method: "DELETE",
        timeoutMs: REQUEST_TIMEOUTS.write,
      }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ["content"] });
      if (vars.mode === "discard-draft") {
        void qc.invalidateQueries({ queryKey: ["content-detail", vars.slug] });
      } else {
        qc.removeQueries({ queryKey: ["content-detail", vars.slug] });
      }
      void qc.invalidateQueries({ queryKey: ["content-sync-status"] });
    },
  });
}

export type AdminContentExportArg = string | { slug?: string; series?: string; format?: "bundle" | "markdown" };
export type AdminContentExportResult =
  | ContentBundle
  | SeriesMarkdownExport
  | { slug: string; ext: string; sha256: string; raw: string; updatedAt: string };

export function exportAdminContent(arg?: AdminContentExportArg) {
  return requestJson<AdminContentExportResult>(
    ADMIN_API_ROUTES.contentExport(arg),
    { timeoutMs: REQUEST_TIMEOUTS.write },
  );
}

export function useMutateSeries() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SeriesMutationOp) =>
      requestJson<SeriesMutationResult>(ADMIN_API_ROUTES.contentSeries, {
        method: "POST",
        body,
        timeoutMs: REQUEST_TIMEOUTS.write,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["content"] });
      void qc.invalidateQueries({ queryKey: ["content-detail"] });
      void qc.invalidateQueries({ queryKey: ["content-sync-status"] });
    },
  });
}

export function downloadTextFile(filename: string, text: string, mime = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click(); URL.revokeObjectURL(url);
}

export const useImportContent = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ContentImportRequest | (ContentBundle & { conflictPolicy?: ContentImportRequest["conflictPolicy"]; dryRun?: boolean })) =>
      requestJson<ContentImportResult>(ADMIN_API_ROUTES.contentImport, { method: "POST", body, timeoutMs: REQUEST_TIMEOUTS.write }),
    onSuccess: (_res, vars) => {
      if (!vars.dryRun) {
        void qc.invalidateQueries({ queryKey: ["content"] });
        void qc.invalidateQueries({ queryKey: ["content-sync-status"] });
      }
    },
  });
};

export const useContentVersion = (slug: string, options?: { enabled?: boolean; refetchInterval?: number | false }) => useQuery({
  queryKey: ["content-version", slug],
  enabled: options?.enabled !== false && Boolean(slug),
  refetchInterval: options?.refetchInterval,
  queryFn: ({ signal }) => requestJson<ContentVersionSnapshot>(`/admin/content/release/${enc(slug)}/version`, { signal, backgroundPoll: Boolean(options?.refetchInterval) }),
});

export const useLatestContentRelease = (slug: string, options?: { enabled?: boolean; refetchInterval?: number | false }) => useQuery({
  queryKey: ["content-release-latest", slug],
  enabled: options?.enabled !== false && Boolean(slug),
  refetchInterval: options?.refetchInterval,
  queryFn: ({ signal }) => requestJson<ContentRelease | null>(`/admin/content/release/target/${enc(slug)}/latest`, { signal, backgroundPoll: Boolean(options?.refetchInterval) }),
});

export const usePrepareContentRelease = () => useMutation({
  mutationFn: (input: { slug: string; grantId?: string; changeId?: string; requestKey?: string; versionNote?: string; createVersionTag?: boolean }) =>
    requestJson<ContentRelease>("/admin/content/release/prepare", { method: "POST", body: input, timeoutMs: REQUEST_TIMEOUTS.write }),
});

export const useTriggerContentRelease = () => useMutation({
  mutationFn: (input: { slug: string; releaseId: string }) =>
    requestJson<ReleaseResult>("/admin/content/release", { method: "POST", body: input, timeoutMs: REQUEST_TIMEOUTS.write }),
});

export const useVerifyContentRelease = () => useMutation({ mutationFn: (id: string) => requestJson<ReleaseVerificationResult>(`/admin/content/release/${enc(id)}/verify`, { method: "POST", timeoutMs: 30_000 }) });
export const useReconcileContentRelease = () => useMutation({ mutationFn: (id: string) => requestJson<ReleaseReconcileResult>(`/admin/content/release/${enc(id)}/reconcile`, { method: "POST", timeoutMs: 30_000 }) });
export const useCancelContentRelease = () => useMutation({ mutationFn: (id: string) => requestJson<ReleaseCancelResult>(`/admin/content/release/${enc(id)}/cancel`, { method: "POST", timeoutMs: 30_000 }) });

export function useContentVersionHistory(slug: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["content-version-history", slug],
    enabled: options?.enabled !== false && Boolean(slug),
    queryFn: ({ signal }) => requestJson<{ slug: string; versions: AdminArticleVersionEntry[] }>(ADMIN_API_ROUTES.contentHistory(slug), { signal }),
  });
}

export function fetchContentVersionDetail(slug: string, version: number) {
  return requestJson<{ slug: string; version: AdminArticleVersionEntry; body: string }>(`${ADMIN_API_ROUTES.contentHistory(slug)}/${version}`, { timeoutMs: REQUEST_TIMEOUTS.read });
}

export function fetchContentVersionDiff(slug: string, a: number, b: number) {
  return requestJson<{ slug: string; a: AdminArticleVersionEntry; b: AdminArticleVersionEntry; diff: TextDiffSummary }>(
    `${ADMIN_API_ROUTES.contentDetail(slug)}/diff/${a}/${b}`,
    { timeoutMs: REQUEST_TIMEOUTS.read },
  );
}

export function useDeleteContentVersionTag(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) =>
      requestJson<{ ok: boolean; slug: string; versions: AdminArticleVersionEntry[] }>(
        `${ADMIN_API_ROUTES.contentHistory(slug)}/${version}`,
        { method: "DELETE", timeoutMs: REQUEST_TIMEOUTS.write },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["content-version-history", slug] });
      void qc.invalidateQueries({ queryKey: ["content-version", slug] });
    },
  });
}

export function useRecordSocialShare(slug: string) {
  return useMutation({
    mutationFn: (body: { channel?: string; angle?: string; note?: string }) =>
      requestJson<{ ok: boolean; record: SocialShareRecord; stats: ContentSocialStats }>(`${ADMIN_API_ROUTES.contentDetail(slug)}/social-shares`, { method: "POST", body }),
  });
}

export function useContentSyncStatus() {
  return useQuery({
    queryKey: ["content-sync-status"],
    queryFn: ({ signal }) => requestJson<ContentSyncStatus>(ADMIN_API_ROUTES.contentSyncStatus, { signal, backgroundPoll: true }),
    refetchInterval: 30_000,
  });
}

export function useContentSyncPull() {
  return useMutation({ mutationFn: () => requestJson<ContentSyncPullResult>(ADMIN_API_ROUTES.contentSyncPull, { method: "POST", timeoutMs: 60_000 }) });
}

export function useContentSyncForceCheck() {
  return useMutation({ mutationFn: () => requestJson<ContentSyncStatus>(`${ADMIN_API_ROUTES.contentSyncStatus}?force=true`, { timeoutMs: 30_000 }) });
}

export function useContentDraftBackup() {
  return useMutation({ mutationFn: () => requestJson<ContentDraftBackupResult>(ADMIN_API_ROUTES.contentBackupDrafts, { method: "POST", timeoutMs: 60_000 }) });
}
