import { useQuery } from "@tanstack/react-query";
import { useDocumentHidden } from "../lib/documentHidden";
import { ApiRequestError, getJson } from "./http";

export interface OpsRequestSummaryResponse {
  readonly waitingCount: number;
}

const OPS_SUMMARY_REFRESH_MS = 30_000;

export function fetchOpsRequestsSummary(signal?: AbortSignal): Promise<OpsRequestSummaryResponse> {
  return getJson<OpsRequestSummaryResponse>("/v1/ops/requests/summary", signal);
}

export function useOpsPendingRequestsCount(enabled: boolean): number {
  const hidden = useDocumentHidden();
  const query = useQuery({
    queryKey: ["ops", "requests", "summary"] as const,
    queryFn: async ({ signal }) => {
      try {
        const res = await fetchOpsRequestsSummary(signal);
        return res.waitingCount;
      } catch (error) {
        if (error instanceof ApiRequestError && (error.code === "forbidden" || error.code === "not_found")) {
          return 0;
        }
        throw error;
      }
    },
    enabled,
    staleTime: 15_000,
    refetchInterval: hidden ? false : OPS_SUMMARY_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  return query.data ?? 0;
}
