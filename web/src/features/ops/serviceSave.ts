import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "../../api/http";
import { type OpsServiceChange, opsServiceSettingsQuery, opsStatusQuery, type OpsServiceSettingsResult, saveOpsServiceChange } from "../../api/ops";
import type { LimitId } from "./limits";

interface ServiceSaveRequest {
  readonly change: OpsServiceChange;
  readonly limit?: LimitId;
}

export function useServiceSave() {
  const queryClient = useQueryClient();
  const settingsKey = opsServiceSettingsQuery(false).queryKey;
  return useMutation({
    scope: { id: "ops-service-settings" },
    mutationFn: ({ change }: ServiceSaveRequest) => saveOpsServiceChange(change),
    onMutate: () => queryClient.cancelQueries({ queryKey: settingsKey }),
    onSuccess: async (saved, { change }) => {
      await queryClient.cancelQueries({ queryKey: settingsKey });
      const next: OpsServiceSettingsResult = { kind: "ok", settings: saved };
      queryClient.setQueryData(settingsKey, next);
      const refreshed = queryClient.invalidateQueries({ queryKey: opsStatusQuery(false).queryKey });
      if (change.kind === "realtime_limits" || change.kind === "assist_enabled" || change.kind === "assist_budget") await refreshed;
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: settingsKey }),
  });
}

export type ServiceSave = ReturnType<typeof useServiceSave>;

export const saveFailureText = (error: Error): string => `저장하지 못했습니다. ${error instanceof ApiRequestError ? error.message : "잠시 뒤 다시 시도해 주세요"}`;
