import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import type { OpsAssistCalls } from "./generated/contract/OpsAssistCalls";
import type { OpsFeedLag } from "./generated/contract/OpsFeedLag";
import type { OpsFeedLimits } from "./generated/contract/OpsFeedLimits";
import type { OpsMailLimit } from "./generated/contract/OpsMailLimit";
import type { OpsRealtimeLimits } from "./generated/contract/OpsRealtimeLimits";
import type { OpsServiceSettings } from "./generated/contract/OpsServiceSettings";
import type { OpsStatus } from "./generated/contract/OpsStatus";
import type { OpsTraffic } from "./generated/contract/OpsTraffic";
import type { OpsTrafficRange } from "./generated/contract/OpsTrafficRange";
import type { SignupGate } from "./generated/contract/SignupGate";
import type { VisitorAccess } from "./generated/contract/VisitorAccess";
import { useDocumentHidden } from "../lib/documentHidden";
import { ApiRequestError, getJson, sendJson } from "./http";
import { withinOpsSlots } from "./opsSlots";

export const OPS_STATUS_PATH = "/v1/ops/status";
export const OPS_STATUS_REFRESH_MS = 10_000;

export type OpsStatusResult =
  | { readonly kind: "ok"; readonly status: OpsStatus }
  | { readonly kind: "denied" };

export async function fetchOpsStatus(signal?: AbortSignal): Promise<OpsStatusResult> {
  try {
    const status = await withinOpsSlots(() => getJson<OpsStatus>(OPS_STATUS_PATH, signal));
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

export const OPS_SERVICE_SETTINGS_PATH = "/v1/ops/service-settings";

export type OpsServiceSettingsResult =
  | { readonly kind: "ok"; readonly settings: OpsServiceSettings }
  | { readonly kind: "denied" };

export async function fetchOpsServiceSettings(signal?: AbortSignal): Promise<OpsServiceSettingsResult> {
  try {
    const settings = await withinOpsSlots(() => getJson<OpsServiceSettings>(OPS_SERVICE_SETTINGS_PATH, signal));
    return { kind: "ok", settings };
  } catch (error) {
    if (error instanceof ApiRequestError && error.code === "not_found") {
      return { kind: "denied" };
    }
    throw error;
  }
}

export function opsServiceSettingsQuery(hidden: boolean) {
  return queryOptions({
    queryKey: ["ops", "service-settings"] as const,
    queryFn: ({ signal }) => fetchOpsServiceSettings(signal),
    refetchInterval: (query) => (hidden || query.state.data?.kind === "denied" ? false : OPS_STATUS_REFRESH_MS),
    refetchIntervalInBackground: false,
  });
}

export function useOpsServiceSettings() {
  return useQuery(opsServiceSettingsQuery(useDocumentHidden()));
}

export type OpsServiceChange =
  | { readonly kind: "visitor_access"; readonly visitorAccess: VisitorAccess }
  | { readonly kind: "signup_gate"; readonly gate: SignupGate }
  | { readonly kind: "max_accounts"; readonly maxAccounts: number }
  | { readonly kind: "realtime_limits"; readonly limits: OpsRealtimeLimits }
  | { readonly kind: "assist_enabled"; readonly enabled: boolean }
  | { readonly kind: "assist_budget"; readonly dailyBudgetMicros: number }
  | { readonly kind: "feed_limits"; readonly limits: OpsFeedLimits }
  | { readonly kind: "assist_calls"; readonly calls: OpsAssistCalls }
  | { readonly kind: "mail_limit"; readonly limit: OpsMailLimit };

function serviceChangeRequest(change: OpsServiceChange): { readonly path: string; readonly body: object } {
  switch (change.kind) {
    case "visitor_access":
      return { path: "/v1/ops/visitor-access", body: { visitorAccess: change.visitorAccess } };
    case "signup_gate":
      return { path: "/v1/ops/signup", body: { signup: change.gate } };
    case "max_accounts":
      return { path: "/v1/ops/signup", body: { maxAccounts: change.maxAccounts } };
    case "realtime_limits":
      return { path: "/v1/ops/realtime-limits", body: change.limits };
    case "assist_enabled":
      return { path: "/v1/ops/assist", body: { enabled: change.enabled } };
    case "assist_budget":
      return { path: "/v1/ops/assist", body: { dailyBudgetMicros: change.dailyBudgetMicros } };
    case "feed_limits":
      return { path: "/v1/ops/feed-limits", body: change.limits };
    case "assist_calls":
      return { path: "/v1/ops/assist-calls", body: change.calls };
    case "mail_limit":
      return { path: "/v1/ops/mail-limit", body: change.limit };
    default: {
      const _exhaustive: never = change;
      return _exhaustive;
    }
  }
}

export function saveOpsServiceChange(change: OpsServiceChange): Promise<OpsServiceSettings> {
  const { path, body } = serviceChangeRequest(change);
  return sendJson<OpsServiceSettings>("POST", path, JSON.stringify(body));
}

export const OPS_TRAFFIC_PATH = "/v1/ops/traffic";
export const OPS_TRAFFIC_REFRESH_MS = 60_000;

export type OpsTrafficResult =
  | { readonly kind: "ok"; readonly traffic: OpsTraffic }
  | { readonly kind: "denied" };

export async function fetchOpsTraffic(range: OpsTrafficRange, signal?: AbortSignal): Promise<OpsTrafficResult> {
  try {
    const traffic = await withinOpsSlots(() => getJson<OpsTraffic>(`${OPS_TRAFFIC_PATH}?range=${range}`, signal));
    return { kind: "ok", traffic };
  } catch (error) {
    if (error instanceof ApiRequestError && error.code === "not_found") {
      return { kind: "denied" };
    }
    throw error;
  }
}

export function opsTrafficQuery(range: OpsTrafficRange, hidden: boolean) {
  return queryOptions({
    queryKey: ["ops", "traffic", range] as const,
    queryFn: ({ signal }) => fetchOpsTraffic(range, signal),
    refetchInterval: (query) => (hidden || query.state.data?.kind === "denied" ? false : OPS_TRAFFIC_REFRESH_MS),
    refetchIntervalInBackground: false,
    staleTime: OPS_TRAFFIC_REFRESH_MS,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
  });
}

export function useOpsTraffic(range: OpsTrafficRange) {
  return useQuery(opsTrafficQuery(range, useDocumentHidden()));
}

export const OPS_FEED_LAG_PATH = "/v1/ops/feed-lag";

export type OpsFeedLagResult =
  | { readonly kind: "ok"; readonly lag: OpsFeedLag }
  | { readonly kind: "denied" };

export async function fetchOpsFeedLag(range: OpsTrafficRange, signal?: AbortSignal): Promise<OpsFeedLagResult> {
  try {
    const lag = await withinOpsSlots(() => getJson<OpsFeedLag>(`${OPS_FEED_LAG_PATH}?range=${range}`, signal));
    return { kind: "ok", lag };
  } catch (error) {
    if (error instanceof ApiRequestError && error.code === "not_found") {
      return { kind: "denied" };
    }
    throw error;
  }
}

export function useOpsFeedLag(range: OpsTrafficRange) {
  const hidden = useDocumentHidden();
  return useQuery({
    queryKey: ["ops", "feed-lag", range] as const,
    queryFn: ({ signal }) => fetchOpsFeedLag(range, signal),
    refetchInterval: (query) => (hidden || query.state.data?.kind === "denied" ? false : OPS_TRAFFIC_REFRESH_MS),
    refetchIntervalInBackground: false,
    staleTime: OPS_TRAFFIC_REFRESH_MS,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
  });
}
