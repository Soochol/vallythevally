import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicMode } from "../public-mode/serverMode";
import { useAccountStore } from "../stores/account";
import type { CollectorAccess } from "./generated/CollectorAccess";
import type { CollectorCoverage } from "./generated/CollectorCoverage";
import type { CollectorDisk } from "./generated/CollectorDisk";
import type { CollectorStatusPage } from "./generated/CollectorStatusPage";
import { ApiRequestError, getJson } from "./http";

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

function subscribeDocumentVisibility(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function readDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

export function useDocumentHidden(): boolean {
  return useSyncExternalStore(subscribeDocumentVisibility, readDocumentHidden, () => false);
}

export function loginKey(status: ReturnType<typeof useAccountStore.getState>["status"]): string | null {
  if (!status) return null;
  return status.state === "signed_in" || status.state === "owner_mismatch" ? `${status.provider}:${status.accountId}` : status.state;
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
  const base = collectorBasePath(publicMode);
  return useQuery({
    queryKey: ["collector", "status", publicMode ? "public" : "local"],
    queryFn: ({ signal }) => getJson<CollectorStatusPage>(`${base}/status`, signal),
    refetchInterval: (query) => (hidden || (publicMode && isOpsDeniedError(query.state.error)) ? false : publicMode ? PUBLIC_STATUS_REFRESH_MS : STATUS_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}

export function useCollectorCoverage() {
  const publicMode = usePublicMode();
  const hidden = useDocumentHidden();
  const base = collectorBasePath(publicMode);
  return useQuery({
    queryKey: ["collector", "coverage", publicMode ? "public" : "local"],
    queryFn: ({ signal }) => getJson<CollectorCoverage>(`${base}/coverage`, signal),
    refetchInterval: (query) => (hidden || (publicMode && isOpsDeniedError(query.state.error)) ? false : publicMode ? PUBLIC_SLOW_REFRESH_MS : SLOW_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}

export function useCollectorDisk() {
  const publicMode = usePublicMode();
  const hidden = useDocumentHidden();
  const base = collectorBasePath(publicMode);
  return useQuery({
    queryKey: ["collector", "disk", publicMode ? "public" : "local"],
    queryFn: ({ signal }) => getJson<CollectorDisk>(`${base}/disk`, signal),
    refetchInterval: (query) => (hidden || (publicMode && isOpsDeniedError(query.state.error)) ? false : publicMode ? PUBLIC_SLOW_REFRESH_MS : SLOW_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}
