import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ActivityCounts, ActivityPage, AdminArticleVersionEntry, AdminAuditLogItem, ContentBundle,
  ContentDeleteMode, ContentDeleteResult, ContentDraftBackupResult, ContentImportRequest,
  ContentImportResult, ContentLedger, ContentLedgerEntry, ContentRelease, ContentSocialStats,
  ContentSyncPullResult, ContentSyncStatus, ContentVersionSnapshot, ConversationLogDetail,
  GraphHealthView, GuestQuotaView, KnowledgeGraph, ModelConfigView, ModelEntryView, ModelPresetView,
  ModelProviderView, ModelTestResult, OpsCapabilities, OpsContentDetail, ProtocolInfoView,
  ReleaseCancelResult, ReleaseReconcileResult, ReleaseResult, ReleaseVerificationResult,
  RuntimeLogChannel, RuntimeLogPage, RuntimeMetrics, RuntimeRequestPage, SocialShareRecord,
  TextDiffSummary,
} from "@walker/shared";
import { ADMIN_API_ROUTES } from "@walker/shared";
import { ApiError, requestJson, REQUEST_TIMEOUTS, setAdminToken } from "./http";

const enc = encodeURIComponent;

export type {
  AdminArticleVersionEntry,
  AdminAuditLogItem,
  GraphHealthView,
  GuestQuotaView,
  ModelConfigView,
  ModelEntryView,
  ModelPresetView,
  ModelProviderView,
  ModelTestResult,
  ProtocolInfoView,
};

export const useCapabilities = () => useQuery({
  queryKey: ["ops-capabilities"],
  queryFn: ({ signal }) => requestJson<OpsCapabilities>("/ops/capabilities", { signal, backgroundPoll: true }),
  refetchInterval: 30_000,
});

export function useDeployedAdminVersion() {
  return useQuery({
    queryKey: ["admin-deployed-version"],
    queryFn: async ({ signal }): Promise<string | null> => {
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store", signal });
      if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
      const body = (await res.json()) as { version?: unknown };
      return typeof body?.version === "string" && body.version.trim() ? body.version.trim() : null;
    },
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
}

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
      const res = await requestJson<ContentLedger>("/admin/content/ledger", { signal });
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
      const data = await requestJson<OpsContentDetail>(`/admin/content/${enc(slug)}`, { signal });
      return { data: { ...data, id: data.slug } };
    },
  });
}

export function fetchContentDetail(slug: string): Promise<OpsContentDetail> {
  return requestJson<OpsContentDetail>(`/admin/content/${enc(slug)}`, { timeoutMs: REQUEST_TIMEOUTS.read });
}

export function useSaveContent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, raw, expectedHash }: { slug: string; raw: string; expectedHash: string | null }) =>
      requestJson<OpsContentDetail>(`/admin/content/${enc(slug)}`, {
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
      requestJson<ContentDeleteResult>(`/admin/content/${enc(slug)}${mode ? `?mode=${enc(mode)}` : ""}`, {
        method: "DELETE",
        timeoutMs: REQUEST_TIMEOUTS.write,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["content"] });
      void qc.invalidateQueries({ queryKey: ["content-detail"] });
      void qc.invalidateQueries({ queryKey: ["content-sync-status"] });
    },
  });
}

export function exportAdminContent(slug?: string) {
  return requestJson<ContentBundle | { slug: string; ext: string; sha256: string; raw: string; updatedAt: string }>(
    slug ? `/admin/content/export?slug=${enc(slug)}` : "/admin/content/export",
    { timeoutMs: REQUEST_TIMEOUTS.write },
  );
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
      requestJson<ContentImportResult>("/admin/content/import", { method: "POST", body, timeoutMs: REQUEST_TIMEOUTS.write }),
    onSuccess: (_res, vars) => { if (!vars.dryRun) { void qc.invalidateQueries({ queryKey: ["content"] }); void qc.invalidateQueries({ queryKey: ["content-sync-status"] }); } },
  });
};

export const useConversationLogDetail = (id: string) => useQuery({
  queryKey: ["conversation-log", id], enabled: Boolean(id),
  queryFn: ({ signal }) => requestJson<ConversationLogDetail>(`/ops/conversations/${enc(id)}`, { signal }),
});

export function useDeleteConversationLog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      requestJson<{ id: string; state: string; lastErrorCode?: string | null }>(
        `/admin/log-resources/conversations/${enc(id)}`,
        { method: "DELETE", timeoutMs: REQUEST_TIMEOUTS.write },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["activity"] });
      void qc.invalidateQueries({ queryKey: ["activity-counts"] });
    },
  });
}

export const useGraphHealth = (options?: { enabled?: boolean }) => useQuery({
  queryKey: ["graph-health"], enabled: options?.enabled !== false,
  queryFn: ({ signal }) => requestJson<GraphHealthView>(ADMIN_API_ROUTES.graphHealth, { signal }),
});

export const useKnowledgeGraph = (options?: { enabled?: boolean }) => useQuery({
  queryKey: ["knowledge-graph"], enabled: options?.enabled !== false, retry: false,
  queryFn: ({ signal }) => requestJson<KnowledgeGraph>(ADMIN_API_ROUTES.graph, { signal }),
});

export function useAdminAuditLog(input: { writeOnly: boolean; before: string | null; limit?: number }) {
  const limit = input.limit ?? 30;
  return useQuery({
    queryKey: ["admin-audit-log", input.writeOnly, input.before, limit],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({ limit: String(limit) });
      if (input.writeOnly) p.set("method", "WRITE");
      if (input.before) p.set("before", input.before);
      return requestJson<{ items: AdminAuditLogItem[]; next: string | null }>(`${ADMIN_API_ROUTES.adminLog}?${p}`, { signal });
    },
  });
}

export const useContentVersion = (slug: string, options?: { enabled?: boolean; refetchInterval?: number | false }) => useQuery({
  queryKey: ["content-version", slug], enabled: options?.enabled !== false && Boolean(slug), refetchInterval: options?.refetchInterval,
  queryFn: ({ signal }) => requestJson<ContentVersionSnapshot>(`/admin/content/release/${enc(slug)}/version`, { signal, backgroundPoll: Boolean(options?.refetchInterval) }),
});

export const useLatestContentRelease = (slug: string, options?: { enabled?: boolean; refetchInterval?: number | false }) => useQuery({
  queryKey: ["content-release-latest", slug], enabled: options?.enabled !== false && Boolean(slug), refetchInterval: options?.refetchInterval,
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

export const useRuntimeMetrics = (options: { refetchInterval?: number | false } = {}) => useQuery({
  queryKey: ["runtime-metrics"], refetchInterval: options.refetchInterval,
  queryFn: ({ signal }) => requestJson<RuntimeMetrics>("/ops/runtime/metrics", { signal, backgroundPoll: true }),
});

export function useRuntimeRequests(input: { limit: number; errorsOnly: boolean; humanOnly: boolean; refetchInterval?: number | false }) {
  return useQuery({
    queryKey: ["runtime-requests", input.limit, input.errorsOnly, input.humanOnly],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({ limit: String(input.limit) });
      if (input.errorsOnly) p.set("errorsOnly", "1");
      if (input.humanOnly) p.set("humanOnly", "1");
      return requestJson<RuntimeRequestPage>(`/ops/runtime/requests?${p}`, { signal, backgroundPoll: true });
    },
    refetchInterval: input.refetchInterval,
  });
}

export function useRuntimeLogs(input: { limit: number; channel?: RuntimeLogChannel; errorsOnly: boolean; refetchInterval?: number | false }) {
  return useQuery({
    queryKey: ["runtime-logs", input.limit, input.channel ?? "all", input.errorsOnly],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({ limit: String(input.limit) });
      if (input.channel) p.set("ch", input.channel);
      if (input.errorsOnly) p.set("errorsOnly", "1");
      return requestJson<RuntimeLogPage>(`/ops/runtime/logs?${p}`, { signal, backgroundPoll: true });
    },
    refetchInterval: input.refetchInterval,
  });
}

export function useActivityCounts() {
  return useQuery({
    queryKey: ["activity-counts"],
    queryFn: ({ signal }) => requestJson<ActivityCounts>("/ops/activity/counts", { signal, backgroundPoll: true }),
    refetchInterval: 20_000,
  });
}

export function useActivity(input: { kinds: string; before: string | null; enabled?: boolean }) {
  return useQuery({
    queryKey: ["activity", input.kinds, input.before],
    enabled: input.enabled !== false,
    queryFn: ({ signal }) => {
      const p = new URLSearchParams();
      if (input.kinds) p.set("kinds", input.kinds);
      if (input.before) p.set("before", input.before);
      return requestJson<ActivityPage>(`/ops/activity?${p}`, { signal, backgroundPoll: true });
    },
  });
}

export function useContentVersionHistory(slug: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["content-version-history", slug],
    enabled: options?.enabled !== false && Boolean(slug),
    queryFn: ({ signal }) => requestJson<{ slug: string; versions: AdminArticleVersionEntry[] }>(`/admin/content/${enc(slug)}/history`, { signal }),
  });
}

export function fetchContentVersionDetail(slug: string, version: number) {
  return requestJson<{ slug: string; version: AdminArticleVersionEntry; body: string }>(`/admin/content/${enc(slug)}/history/${version}`, { timeoutMs: REQUEST_TIMEOUTS.read });
}

export function fetchContentVersionDiff(slug: string, a: number, b: number) {
  return requestJson<{ slug: string; a: AdminArticleVersionEntry; b: AdminArticleVersionEntry; diff: TextDiffSummary }>(
    `/admin/content/${enc(slug)}/diff/${a}/${b}`,
    { timeoutMs: REQUEST_TIMEOUTS.read },
  );
}

export function useDeleteContentVersionTag(slug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) =>
      requestJson<{ ok: boolean; slug: string; versions: AdminArticleVersionEntry[] }>(
        `/admin/content/${enc(slug)}/history/${version}`,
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
      requestJson<{ ok: boolean; record: SocialShareRecord; stats: ContentSocialStats }>(`/admin/content/${enc(slug)}/social-shares`, { method: "POST", body }),
  });
}

export function useContentSyncStatus() {
  return useQuery({
    queryKey: ["content-sync-status"],
    queryFn: ({ signal }) => requestJson<ContentSyncStatus>("/admin/content/sync/status", { signal, backgroundPoll: true }),
    refetchInterval: 30_000,
  });
}

export function useContentSyncPull() {
  return useMutation({ mutationFn: () => requestJson<ContentSyncPullResult>("/admin/content/sync/pull", { method: "POST", timeoutMs: 60_000 }) });
}

export function useContentSyncForceCheck() {
  return useMutation({ mutationFn: () => requestJson<ContentSyncStatus>("/admin/content/sync/status?force=true", { timeoutMs: 30_000 }) });
}

export function useContentDraftBackup() {
  return useMutation({ mutationFn: () => requestJson<ContentDraftBackupResult>(ADMIN_API_ROUTES.contentBackupDrafts, { method: "POST", timeoutMs: 60_000 }) });
}

export const useGuestQuota = () => useQuery({
  queryKey: ["guest-quota"],
  queryFn: ({ signal }) => requestJson<GuestQuotaView>(ADMIN_API_ROUTES.guestQuota, { signal }),
});

export function useUpdateGuestQuota() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (quota: number) =>
      requestJson<{ ok: boolean; quota: number }>(ADMIN_API_ROUTES.guestQuota, {
        method: "PUT", body: { quota }, timeoutMs: REQUEST_TIMEOUTS.write,
      }),
    onSuccess: (res) => {
      qc.setQueryData<GuestQuotaView | undefined>(["guest-quota"], (prev) => (prev ? { ...prev, quota: res.quota } : prev));
    },
  });
}

export function useResetGuestQuotas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => requestJson<{ ok: boolean; quota: number }>(ADMIN_API_ROUTES.guestQuotaReset, { method: "POST", timeoutMs: REQUEST_TIMEOUTS.write }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["guest-quota"] }); },
  });
}

export const useModelConfig = () => useQuery({
  queryKey: ["model-config"],
  queryFn: ({ signal }) => requestJson<ModelConfigView>(ADMIN_API_ROUTES.modelConfig, { signal }),
});

export function useSaveModelConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { providerId: string; baseURL: string; protocol: string; apiKey?: string; models: Array<{ id: string; name: string }> }) =>
      requestJson<ModelConfigView>(ADMIN_API_ROUTES.modelConfig, { method: "PUT", body, timeoutMs: REQUEST_TIMEOUTS.write }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["model-config"] }); },
  });
}

export const useTestModelConfig = () => useMutation({
  mutationFn: (providerId: string) =>
    requestJson<ModelTestResult>(ADMIN_API_ROUTES.modelConfigTest, {
      method: "POST", body: { providerId }, timeoutMs: REQUEST_TIMEOUTS.longTask,
    }),
});

export const useChangeAdminPassword = () => useMutation({
  mutationFn: ({ currentPassword, newPassword, username }: { currentPassword: string; newPassword: string; username: string }) =>
    requestJson<{ ok: boolean }>(ADMIN_API_ROUTES.adminPassword, {
      method: "PUT", body: { currentPassword, newPassword }, timeoutMs: REQUEST_TIMEOUTS.write,
    }).then((res) => { setAdminToken(newPassword, username); return res; }),
});
