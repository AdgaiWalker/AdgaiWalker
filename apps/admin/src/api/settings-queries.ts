import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  MediaStorageConfigInput,
  MediaStorageConfigView,
  MediaStorageTestResult,
} from "@walker/shared/media";
import {
  ADMIN_API_ROUTES,
  type GuestQuotaView,
  type ModelConfigView,
  type ModelTestResult,
} from "@walker/shared/ops";
import { requestJson, REQUEST_TIMEOUTS, setAdminToken } from "./http";
import { useAdminMutation } from "./session";

export const useGuestQuota = () => useQuery({
  queryKey: ["guest-quota"],
  queryFn: ({ signal }) => requestJson<GuestQuotaView>(ADMIN_API_ROUTES.guestQuota, { signal }),
});

export function useUpdateGuestQuota() {
  const qc = useQueryClient();
  return useAdminMutation(
    (quota: number) => requestJson<{ ok: boolean; quota: number }>(ADMIN_API_ROUTES.guestQuota, { method: "PUT", body: { quota }, timeoutMs: REQUEST_TIMEOUTS.write }),
    { onSuccess: (res) => qc.setQueryData<GuestQuotaView | undefined>(["guest-quota"], (prev) => (prev ? { ...prev, quota: res.quota } : prev)) },
  );
}

export const useResetGuestQuotas = () => useAdminMutation(
  () => requestJson<{ ok: boolean; quota: number }>(ADMIN_API_ROUTES.guestQuotaReset, { method: "POST", body: { confirm: true }, timeoutMs: REQUEST_TIMEOUTS.write }),
  { invalidate: () => [["guest-quota"]] },
);

export const useModelConfig = () => useQuery({
  queryKey: ["model-config"],
  queryFn: ({ signal }) => requestJson<ModelConfigView>(ADMIN_API_ROUTES.modelConfig, { signal }),
});

export const useSaveModelConfig = () => useAdminMutation(
  (body: { providerId: string; baseURL: string; protocol: string; apiKey?: string; models: Array<{ id: string; name: string }> }) =>
    requestJson<ModelConfigView>(ADMIN_API_ROUTES.modelConfig, { method: "PUT", body, timeoutMs: REQUEST_TIMEOUTS.write }),
  { invalidate: () => [["model-config"]] },
);

export const useTestModelConfig = () => useAdminMutation(
  (providerId: string) => requestJson<ModelTestResult>(ADMIN_API_ROUTES.modelConfigTest, { method: "POST", body: { providerId }, timeoutMs: REQUEST_TIMEOUTS.longTask }),
);

export const useChangeAdminPassword = () => useAdminMutation(
  ({ currentPassword, newPassword, username }: { currentPassword: string; newPassword: string; username: string }) =>
    requestJson<{ ok: boolean }>(ADMIN_API_ROUTES.adminPassword, {
      method: "PUT", body: { currentPassword, newPassword }, timeoutMs: REQUEST_TIMEOUTS.write,
    }).then((res) => { setAdminToken(newPassword, username); return res; }),
);

export const useMediaStorageConfig = () => useQuery({
  queryKey: ["media-storage"],
  queryFn: ({ signal }) => requestJson<MediaStorageConfigView>(ADMIN_API_ROUTES.mediaStorage, { signal }),
});

export const useSaveMediaStorageConfig = () => useAdminMutation(
  (body: MediaStorageConfigInput) =>
    requestJson<MediaStorageConfigView>(ADMIN_API_ROUTES.mediaStorage, {
      method: "PUT",
      body,
      timeoutMs: REQUEST_TIMEOUTS.write,
    }),
  { invalidate: () => [["media-storage"]] },
);

export const useClearMediaStorageConfig = () => useAdminMutation(
  () =>
    requestJson<MediaStorageConfigView>(ADMIN_API_ROUTES.mediaStorage, {
      method: "DELETE",
      body: { confirm: true },
      timeoutMs: REQUEST_TIMEOUTS.write,
    }),
  { invalidate: () => [["media-storage"]] },
);

export const useTestMediaStorage = () => useAdminMutation(
  () =>
    requestJson<MediaStorageTestResult>(ADMIN_API_ROUTES.mediaStorageTest, {
      method: "POST",
      timeoutMs: REQUEST_TIMEOUTS.write,
    }),
);
