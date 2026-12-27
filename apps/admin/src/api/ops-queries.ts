import { useQuery } from "@tanstack/react-query";
import type { ConversationLogDetail } from "@walker/shared/assistant";
import type { KnowledgeGraph } from "@walker/shared/graph";
import {
  ADMIN_API_ROUTES,
  type ActivityCounts,
  type ActivityPage,
  type AdminAuditLogItem,
  type GraphHealthView,
  type OpsCapabilities,
  type RuntimeLogChannel,
  type RuntimeLogPage,
  type RuntimeMetrics,
  type RuntimeRequestPage,
} from "@walker/shared/ops";
import { requestJson, REQUEST_TIMEOUTS } from "./http";
import { useAdminMutation } from "./session";

const enc = encodeURIComponent;

export const useCapabilities = () => useQuery({
  queryKey: ["ops-capabilities"],
  queryFn: ({ signal }) => requestJson<OpsCapabilities>(ADMIN_API_ROUTES.capabilities, { signal, backgroundPoll: true }),
  refetchInterval: 30_000,
});

export const useDeployedAdminVersion = () => useQuery({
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

export const useConversationLogDetail = (id: string) => useQuery({
  queryKey: ["conversation-log", id],
  enabled: Boolean(id),
  queryFn: ({ signal }) => requestJson<ConversationLogDetail>(ADMIN_API_ROUTES.conversationDetail(id), { signal }),
});

export const useDeleteConversationLog = () => useAdminMutation(
  (id: string) => requestJson<{ id: string; state: string; lastErrorCode?: string | null }>(ADMIN_API_ROUTES.logResourceConversation(id), { method: "DELETE", timeoutMs: REQUEST_TIMEOUTS.write }),
  { invalidate: () => [["activity"], ["activity-counts"]] },
);

export const useGraphHealth = (enabledOrOptions: boolean | { enabled?: boolean } = true) => {
  const enabled = typeof enabledOrOptions === "boolean" ? enabledOrOptions : enabledOrOptions.enabled !== false;
  return useQuery({
    queryKey: ["graph-health"],
    enabled,
    queryFn: ({ signal }) => requestJson<GraphHealthView>(ADMIN_API_ROUTES.graphHealth, { signal }),
  });
};

export const useKnowledgeGraph = (options?: { enabled?: boolean }) => useQuery({
  queryKey: ["knowledge-graph"],
  enabled: options?.enabled !== false,
  retry: false,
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

export const useRuntimeMetrics = (options: { refetchInterval?: number | false } = {}) => useQuery({
  queryKey: ["runtime-metrics"],
  refetchInterval: options.refetchInterval,
  queryFn: ({ signal }) => requestJson<RuntimeMetrics>(ADMIN_API_ROUTES.runtimeMetrics, { signal, backgroundPoll: true }),
});

export function useRuntimeRequests(input: { limit: number; errorsOnly: boolean; humanOnly: boolean; refetchInterval?: number | false }) {
  return useQuery({
    queryKey: ["runtime-requests", input.limit, input.errorsOnly, input.humanOnly],
    refetchInterval: input.refetchInterval,
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({ limit: String(input.limit) });
      if (input.errorsOnly) p.set("errorsOnly", "1");
      if (input.humanOnly) p.set("humanOnly", "1");
      return requestJson<RuntimeRequestPage>(`${ADMIN_API_ROUTES.runtimeRequests}?${p}`, { signal, backgroundPoll: true });
    },
  });
}

export function useRuntimeLogs(input: { limit: number; channel?: RuntimeLogChannel; errorsOnly: boolean; refetchInterval?: number | false }) {
  return useQuery({
    queryKey: ["runtime-logs", input.limit, input.channel ?? "all", input.errorsOnly],
    refetchInterval: input.refetchInterval,
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({ limit: String(input.limit) });
      if (input.channel) p.set("ch", input.channel);
      if (input.errorsOnly) p.set("errorsOnly", "1");
      return requestJson<RuntimeLogPage>(`${ADMIN_API_ROUTES.runtimeLogs}?${p}`, { signal, backgroundPoll: true });
    },
  });
}

export const useActivityCounts = () => useQuery({
  queryKey: ["activity-counts"],
  queryFn: ({ signal }) => requestJson<ActivityCounts>(ADMIN_API_ROUTES.activityCounts, { signal, backgroundPoll: true }),
  refetchInterval: 20_000,
});

export const useActivity = (input: { kinds: string; before: string | null; enabled?: boolean }) => useQuery({
  queryKey: ["activity", input.kinds, input.before],
  enabled: input.enabled !== false,
  queryFn: ({ signal }) => {
    const p = new URLSearchParams();
    if (input.kinds) p.set("kinds", input.kinds);
    if (input.before) p.set("before", input.before);
    return requestJson<ActivityPage>(`${ADMIN_API_ROUTES.activity}?${p}`, { signal, backgroundPoll: true });
  },
});
