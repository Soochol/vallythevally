import { useDocumentHidden } from "../lib/documentHidden";
import { useQuery } from "@tanstack/react-query";
import { usePublicMode } from "../api/serverMode";
import { useAccountStore } from "../stores/account";
import type { CollectorAccess } from "../api/generated/CollectorAccess";
import type { CollectorCoverage } from "../api/generated/CollectorCoverage";
import type { CollectorDisk } from "../api/generated/CollectorDisk";
import type { CollectorStatusPage } from "../api/generated/CollectorStatusPage";
import { ApiRequestError, getJson } from "../api/http";
import { withinOpsSlots } from "../api/opsSlots";

export function isOpsDeniedError(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === "not_found";
}

const LOCAL_COLLECTOR = "/api/collector";
const PUBLIC_COLLECTOR = "/v1/ops/collector";
export const STATUS_REFRESH_MS = 5_000;
export const SLOW_REFRESH_MS = 30_000;
export const PUBLIC_STATUS_REFRESH_MS = 10_000;
export const PUBLIC_SLOW_REFRESH_MS = 60_000;

export const collectorBasePath = (publicMode: boolean): string => (publicMode ? PUBLIC_COLLECTOR : LOCAL_COLLECTOR);

function readBoard<T>(publicMode: boolean, part: string, signal: AbortSignal): Promise<T> {
  const read = () => getJson<T>(`${collectorBasePath(publicMode)}/${part}`, signal);
  return publicMode ? withinOpsSlots(read) : read();
}

export function loginKey(status: ReturnType<typeof useAccountStore.getState>["status"]): string | null {
  if (!status) return null;
  return status.state === "signed_in" ? `${status.provider}:${status.accountId}` : status.state;
}

export function useCollectorAccess() {
  const publicMode = usePublicMode();
  const login = loginKey(useAccountStore((s) => s.status));
  return useQuery({
    queryKey: ["collector", "access", login],
    queryFn: ({ signal }) => getJson<CollectorAccess>(`${LOCAL_COLLECTOR}/access`, signal),
    enabled: !publicMode && login !== null,
  });
}

export const collectorAllowed = (access: ReturnType<typeof useCollectorAccess>): boolean => access.data?.access === "allowed";

export function useCollectorStatus() {
  const publicMode = usePublicMode();
  const hidden = useDocumentHidden();
  return useQuery({
    queryKey: ["collector", "status", publicMode ? "public" : "local"],
    queryFn: ({ signal }) => readBoard<CollectorStatusPage>(publicMode, "status", signal),
    refetchInterval: (query) => (hidden || (publicMode && isOpsDeniedError(query.state.error)) ? false : publicMode ? PUBLIC_STATUS_REFRESH_MS : STATUS_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}

export function useCollectorCoverage() {
  const publicMode = usePublicMode();
  const hidden = useDocumentHidden();
  return useQuery({
    queryKey: ["collector", "coverage", publicMode ? "public" : "local"],
    queryFn: ({ signal }) => readBoard<CollectorCoverage>(publicMode, "coverage", signal),
    refetchInterval: (query) => (hidden || (publicMode && isOpsDeniedError(query.state.error)) ? false : publicMode ? PUBLIC_SLOW_REFRESH_MS : SLOW_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}

export function useCollectorDisk() {
  const publicMode = usePublicMode();
  const hidden = useDocumentHidden();
  return useQuery({
    queryKey: ["collector", "disk", publicMode ? "public" : "local"],
    queryFn: ({ signal }) => readBoard<CollectorDisk>(publicMode, "disk", signal),
    refetchInterval: (query) => (hidden || (publicMode && isOpsDeniedError(query.state.error)) ? false : publicMode ? PUBLIC_SLOW_REFRESH_MS : SLOW_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}
