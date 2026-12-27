import { QueryClient, useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ADMIN_API_ROUTES, type OpsCapabilities } from "@walker/shared/ops";
import { requestJson, setAdminToken } from "./http";

export function useAdminMutation<TData, TVars = void>(
  mutationFn: (vars: TVars) => Promise<TData>,
  options: { invalidate?: (vars: TVars, data: TData) => QueryKey[]; onSuccess?: (data: TData, vars: TVars) => void } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data, vars) => {
      for (const key of options.invalidate?.(vars, data) ?? []) {
        void qc.invalidateQueries({ queryKey: key });
      }
      options.onSuccess?.(data, vars);
    },
  });
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 15_000, refetchOnWindowFocus: false },
  },
});

export function clearPrivateSession() {
  setAdminToken();
  queryClient.clear();
}

export const adminSession = {
  async login({ username, token }: { username?: string; token?: string }) {
    setAdminToken(token, username);
    try {
      await requestJson<OpsCapabilities>(ADMIN_API_ROUTES.capabilities);
      return { success: true as const };
    } catch (error) {
      clearPrivateSession();
      return { success: false as const, error: error as Error };
    }
  },
  async logout() {
    clearPrivateSession();
    return { success: true as const };
  },
  async check() {
    try {
      await requestJson<OpsCapabilities>(ADMIN_API_ROUTES.capabilities);
      return { authenticated: true as const };
    } catch (error) {
      return { authenticated: false as const, error: error as Error };
    }
  },
};
