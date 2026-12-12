import { queryOptions, useQuery } from "@tanstack/react-query";
import type { OpsStatus } from "./generated/contract/OpsStatus";
import { useDocumentHidden } from "../lib/documentHidden";
import { ApiRequestError, getJson } from "./http";

export const OPS_STATUS_PATH = "/v1/ops/status";
export const OPS_STATUS_REFRESH_MS = 10_000;

export type OpsStatusResult =
  | { readonly kind: "ok"; readonly status: OpsStatus }
  | { readonly kind: "denied" };

export async function fetchOpsStatus(signal?: AbortSignal): Promise<OpsStatusResult> {
  try {
    const status = await getJson<OpsStatus>(OPS_STATUS_PATH, signal);
    return { kind: "ok", status };
  } catch (error) {
    if (error instanceof ApiRequestError && error.code === "not_found") {
      return { kind: "denied" };
    }
    throw error;
  }
}

export function opsStatusQuery(hidden: boolean) {
  return queryOptions({
    queryKey: ["ops", "status"] as const,
    queryFn: ({ signal }) => fetchOpsStatus(signal),
    refetchInterval: (query) => (hidden || query.state.data?.kind === "denied" ? false : OPS_STATUS_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}

export function useOpsStatus(enabled = true) {
  const hidden = useDocumentHidden();
  return useQuery({
    ...opsStatusQuery(hidden),
    enabled,
  });
}
