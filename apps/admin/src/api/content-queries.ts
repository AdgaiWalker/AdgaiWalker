import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ContentBundle, ContentDeleteMode, ContentDeleteResult, ContentImportConflictPolicy, ContentImportRequest,
  ContentImportResult, ContentSocialStats, SeriesMarkdownExport, SeriesMutationOp, SeriesMutationResult,
  SocialShareRecord,
} from "@walker/shared/content";
import type { TextDiffSummary } from "@walker/shared/diff";
import type {
  AdminTranslationDetail, AdminTranslationSummary, SecondaryLocale, TranslationPublishResult,
} from "@walker/shared/i18n";
import {
  ADMIN_API_ROUTES,
  type AdminArticleVersionEntry, type ContentDraftBackupResult, type ContentLedger, type ContentLedgerEntry,
  type ContentRelease, type ContentSyncPullResult, type ContentSyncStatus, type ContentVersionSnapshot,
  type OpsContentDetail, type ReleaseCancelResult, type ReleaseReconcileResult, type ReleaseResult,
  type ReleaseVerificationResult,
} from "@walker/shared/ops";
import { ApiError, requestJson, REQUEST_TIMEOUTS } from "./http";
import { queryClient, useAdminMutation } from "./session";

const enc = encodeURIComponent;

export function useContent(options?: { enabled?: boolean }) {
  return useQuery<{
    data: Array<ContentLedgerEntry & { id: string }>;
    total: number; generatedAt: string; gitAvailable: boolean; publicationAvailable: boolean;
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

const contentDetailQueryOptions = (slug: string) => ({
  queryKey: ["content-detail", slug] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const data = await requestJson<OpsContentDetail>(ADMIN_API_ROUTES.contentDetail(slug), { signal });
    return { data: { ...data, id: data.slug } };
  },
});

export function useContentDetail(slug: string) {
  return useQuery<{ data: OpsContentDetail & { id: string } }>({
    ...contentDetailQueryOptions(slug),
    enabled: Boolean(slug),
  });
}

export function prefetchContentDetail(slug: string): Promise<void> {
  if (!slug) return Promise.resolve();
  return queryClient.prefetchQuery(contentDetailQueryOptions(slug));
}

export const fetchContentDetail = (slug: string) =>
  requestJson<OpsContentDetail>(ADMIN_API_ROUTES.contentDetail(slug), { timeoutMs: REQUEST_TIMEOUTS.read });

export const useSaveContent = () =>
  useAdminMutation(
    ({ slug, raw, expectedHash }: { slug: string; raw: string; expectedHash: string | null }) =>
      requestJson<OpsContentDetail>(ADMIN_API_ROUTES.contentDetail(slug), { method: "PUT", body: { raw, expectedHash }, timeoutMs: REQUEST_TIMEOUTS.write }),
    { invalidate: (vars) => [["content"], ["content-detail", vars.slug], ["content-sync-status"]] },
  );

export function useDeleteContent() {
  const qc = useQueryClient();
  return useAdminMutation(
    ({ slug, mode }: { slug: string; mode?: ContentDeleteMode }) =>
      requestJson<ContentDeleteResult>(`${ADMIN_API_ROUTES.contentDetail(slug)}${mode ? `?mode=${enc(mode)}` : ""}`, { method: "DELETE", timeoutMs: REQUEST_TIMEOUTS.write }),
    {
      onSuccess: (_data, vars) => {
        void qc.invalidateQueries({ queryKey: ["content"] });
        if (vars.mode === "discard-draft") void qc.invalidateQueries({ queryKey: ["content-detail", vars.slug] });
        else qc.removeQueries({ queryKey: ["content-detail", vars.slug] });
        void qc.invalidateQueries({ queryKey: ["content-sync-status"] });
      },
    },
  );
}

export type AdminContentExportArg = string | { slug?: string; series?: string; format?: "bundle" | "markdown" };
export type AdminContentExportResult =
  | ContentBundle | SeriesMarkdownExport
  | { slug: string; ext: string; sha256: string; raw: string; updatedAt: string };

export const exportAdminContent = (arg?: AdminContentExportArg) =>
  requestJson<AdminContentExportResult>(ADMIN_API_ROUTES.contentExport(arg), { timeoutMs: REQUEST_TIMEOUTS.write });

export function downloadTextFile(filename: string, text: string, mime = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}

export async function exportSeriesFile(series: string, format: "markdown" | "bundle"): Promise<string> {
  const res = await exportAdminContent({ series, format });
  if (format === "markdown" && "markdown" in res) {
    downloadTextFile(res.filename, res.markdown, "text/markdown;charset=utf-8");
    return "已导出系列合集";
  }
  if (format === "bundle" && "items" in res) {
    downloadTextFile(`${series}.json`, JSON.stringify(res, null, 2), "application/json");
    return "已导出系列包";
  }
  return "导出完成";
}

export const useMutateSeries = () =>
  useAdminMutation(
    (body: SeriesMutationOp) => requestJson<SeriesMutationResult>(ADMIN_API_ROUTES.contentSeries, { method: "POST", body, timeoutMs: REQUEST_TIMEOUTS.write }),
    { invalidate: () => [["content"], ["content-detail"], ["content-sync-status"]] },
  );

export const useImportContent = () =>
  useAdminMutation(
    (body: ContentImportRequest | (ContentBundle & { conflictPolicy?: ContentImportRequest["conflictPolicy"]; dryRun?: boolean })) =>
      requestJson<ContentImportResult>(ADMIN_API_ROUTES.contentImport, { method: "POST", body, timeoutMs: REQUEST_TIMEOUTS.write }),
    { invalidate: (vars) => (vars.dryRun ? [] : [["content"], ["content-sync-status"]]) },
  );

export const useContentVersion = (slug: string, options?: { enabled?: boolean; refetchInterval?: number | false }) => useQuery({
  queryKey: ["content-version", slug],
  enabled: options?.enabled !== false && Boolean(slug),
  refetchInterval: options?.refetchInterval,
  queryFn: ({ signal }) => requestJson<ContentVersionSnapshot>(ADMIN_API_ROUTES.contentReleaseVersion(slug), { signal, backgroundPoll: Boolean(options?.refetchInterval) }),
});

export const useLatestContentRelease = (slug: string, options?: { enabled?: boolean; refetchInterval?: number | false }) => useQuery({
  queryKey: ["content-release-latest", slug],
  enabled: options?.enabled !== false && Boolean(slug),
  refetchInterval: options?.refetchInterval,
  queryFn: ({ signal }) => requestJson<ContentRelease | null>(ADMIN_API_ROUTES.contentReleaseLatest(slug), { signal, backgroundPoll: Boolean(options?.refetchInterval) }),
});

export const usePrepareContentRelease = () => useAdminMutation(
  (input: { slug: string; requestKey?: string; versionNote?: string; createVersionTag?: boolean }) =>
    requestJson<ContentRelease>(ADMIN_API_ROUTES.contentReleasePrepare, { method: "POST", body: input, timeoutMs: REQUEST_TIMEOUTS.write }),
);

export const useTriggerContentRelease = () => useAdminMutation(
  (input: { slug: string; releaseId: string }) => requestJson<ReleaseResult>(ADMIN_API_ROUTES.contentRelease, { method: "POST", body: input, timeoutMs: REQUEST_TIMEOUTS.write }),
);

export const useVerifyContentRelease = () => useAdminMutation((id: string) => requestJson<ReleaseVerificationResult>(ADMIN_API_ROUTES.contentReleaseVerify(id), { method: "POST", timeoutMs: REQUEST_TIMEOUTS.write }));
export const useReconcileContentRelease = () => useAdminMutation((id: string) => requestJson<ReleaseReconcileResult>(ADMIN_API_ROUTES.contentReleaseReconcile(id), { method: "POST", timeoutMs: REQUEST_TIMEOUTS.write }));
export const useCancelContentRelease = () => useAdminMutation((id: string) => requestJson<ReleaseCancelResult>(ADMIN_API_ROUTES.contentReleaseCancel(id), { method: "POST", timeoutMs: REQUEST_TIMEOUTS.write }));

export const useContentVersionHistory = (slug: string, options?: { enabled?: boolean }) => useQuery({
  queryKey: ["content-version-history", slug],
  enabled: options?.enabled !== false && Boolean(slug),
  queryFn: ({ signal }) => requestJson<{ slug: string; versions: AdminArticleVersionEntry[] }>(ADMIN_API_ROUTES.contentHistory(slug), { signal }),
});

export const fetchContentVersionDetail = (slug: string, version: number) =>
  requestJson<{ slug: string; version: AdminArticleVersionEntry; body: string }>(`${ADMIN_API_ROUTES.contentHistory(slug)}/${version}`, { timeoutMs: REQUEST_TIMEOUTS.read });

export const fetchContentVersionDiff = (slug: string, a: number, b: number) =>
  requestJson<{ slug: string; a: AdminArticleVersionEntry; b: AdminArticleVersionEntry; diff: TextDiffSummary }>(
    `${ADMIN_API_ROUTES.contentDetail(slug)}/diff/${a}/${b}`,
    { timeoutMs: REQUEST_TIMEOUTS.read },
  );

export const useDeleteContentVersionTag = (slug: string) => useAdminMutation(
  (version: number) => requestJson<{ ok: boolean; slug: string; versions: AdminArticleVersionEntry[] }>(`${ADMIN_API_ROUTES.contentHistory(slug)}/${version}`, { method: "DELETE", timeoutMs: REQUEST_TIMEOUTS.write }),
  { invalidate: () => [["content-version-history", slug], ["content-version", slug]] },
);

export const useRecordSocialShare = (slug: string) => useAdminMutation(
  (body: { channel?: string; angle?: string; note?: string }) =>
    requestJson<{ ok: boolean; record: SocialShareRecord; stats: ContentSocialStats }>(`${ADMIN_API_ROUTES.contentDetail(slug)}/social-shares`, { method: "POST", body }),
);

export const useContentSyncStatus = () => useQuery({
  queryKey: ["content-sync-status"],
  queryFn: ({ signal }) => requestJson<ContentSyncStatus>(ADMIN_API_ROUTES.contentSyncStatus, { signal, backgroundPoll: true }),
  refetchInterval: 30_000,
});

export const useContentSyncPull = () => useAdminMutation(() => requestJson<ContentSyncPullResult>(ADMIN_API_ROUTES.contentSyncPull, { method: "POST", timeoutMs: REQUEST_TIMEOUTS.sync }));
export const useContentDraftBackup = () => useAdminMutation(() => requestJson<ContentDraftBackupResult>(ADMIN_API_ROUTES.contentBackupDrafts, { method: "POST", timeoutMs: REQUEST_TIMEOUTS.sync }));

export const useContentTranslations = (slug: string, options?: { enabled?: boolean }) => useQuery({
  queryKey: ["content-translations", slug],
  enabled: options?.enabled !== false && Boolean(slug),
  queryFn: ({ signal }) =>
    requestJson<{ slug: string; sourceHash: string; items: AdminTranslationSummary[] }>(
      ADMIN_API_ROUTES.contentTranslations(slug),
      { signal },
    ),
});

export const useContentTranslation = (
  slug: string,
  locale: SecondaryLocale,
  options?: { enabled?: boolean },
) => useQuery({
  queryKey: ["content-translation", slug, locale],
  enabled: options?.enabled !== false && Boolean(slug),
  queryFn: ({ signal }) =>
    requestJson<AdminTranslationDetail>(ADMIN_API_ROUTES.contentTranslation(slug, locale), { signal }),
});

export const useSaveContentTranslation = () => useAdminMutation(
  ({ slug, locale, raw, expectedHash }: { slug: string; locale: SecondaryLocale; raw: string; expectedHash: string | null }) =>
    requestJson<AdminTranslationDetail>(ADMIN_API_ROUTES.contentTranslation(slug, locale), {
      method: "PUT",
      body: { raw, expectedHash },
      timeoutMs: REQUEST_TIMEOUTS.write,
    }),
  {
    invalidate: (vars) => [
      ["content"],
      ["content-translations", vars.slug],
      ["content-translation", vars.slug, vars.locale],
      ["content-sync-status"],
    ],
  },
);

export const usePublishContentTranslation = () => useAdminMutation(
  ({ slug, locale }: { slug: string; locale: SecondaryLocale }) =>
    requestJson<TranslationPublishResult>(ADMIN_API_ROUTES.contentTranslationPublish(slug, locale), {
      method: "POST",
      body: { confirm: true },
      timeoutMs: REQUEST_TIMEOUTS.sync,
    }),
  {
    invalidate: (vars) => [
      ["content"],
      ["content-translations", vars.slug],
      ["content-translation", vars.slug, vars.locale],
      ["content-sync-status"],
    ],
  },
);

export const useDeleteContentTranslation = () => useAdminMutation(
  ({ slug, locale }: { slug: string; locale: SecondaryLocale }) =>
    requestJson<{ ok: boolean; slug: string; locale: SecondaryLocale; scope: string; commit?: string }>(
      ADMIN_API_ROUTES.contentTranslation(slug, locale),
      {
        method: "DELETE",
        body: { confirm: true },
        timeoutMs: REQUEST_TIMEOUTS.sync,
      },
    ),
  {
    invalidate: (vars) => [
      ["content"],
      ["content-translations", vars.slug],
      ["content-translation", vars.slug, vars.locale],
      ["content-sync-status"],
    ],
  },
);
