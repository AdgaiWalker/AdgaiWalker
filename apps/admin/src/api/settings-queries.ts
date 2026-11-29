import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GuestQuotaView, ModelConfigView, ModelTestResult } from "@walker/shared";
import { ADMIN_API_ROUTES } from "@walker/shared";
import { requestJson, REQUEST_TIMEOUTS, setAdminToken } from "./http";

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
