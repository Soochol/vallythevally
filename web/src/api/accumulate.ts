import type { AccumulateOutcome } from "./generated/AccumulateOutcome";
import type { AccumulateOverview } from "./generated/AccumulateOverview";
import type { AccumulateRule } from "./generated/AccumulateRule";
import type { AccumulateRuleInput } from "./generated/AccumulateRuleInput";
import type { AccumulateRuleModeInput } from "./generated/AccumulateRuleModeInput";
import type { AccumulateRun } from "./generated/AccumulateRun";
import type { AccumulateRunsPage } from "./generated/AccumulateRunsPage";
import type { AccumulateSettings } from "./generated/AccumulateSettings";
import type { AccumulateSettingsInput } from "./generated/AccumulateSettingsInput";
import { getJson, putJson, sendJson, sendNoContent } from "./http";

const ORDER_HEADERS = { "X-Vally-Order": "1" };

export interface AccumulateRunsQuery {
  rule?: string;
  outcome?: AccumulateOutcome;
  before?: number;
  limit?: number;
}

export const fetchAccumulateOverview = (signal?: AbortSignal): Promise<AccumulateOverview> =>
  getJson<AccumulateOverview>("/api/accumulate", signal);

export const createAccumulateRule = (input: AccumulateRuleInput): Promise<AccumulateRule> =>
  sendJson<AccumulateRule>(
    "POST",
    "/api/accumulate/rules",
    JSON.stringify(input),
    input.mode === "live" ? { headers: ORDER_HEADERS } : {},
  );

export const updateAccumulateRule = (id: string, input: AccumulateRuleInput): Promise<AccumulateRule> =>
  putJson<AccumulateRule>(`/api/accumulate/rules/${encodeURIComponent(id)}`, input, { headers: ORDER_HEADERS });

export const deleteAccumulateRule = (id: string): Promise<void> =>
  sendNoContent("DELETE", `/api/accumulate/rules/${encodeURIComponent(id)}`, "{}");

export const setAccumulateRuleMode = (id: string, input: AccumulateRuleModeInput): Promise<AccumulateRule> =>
  putJson<AccumulateRule>(`/api/accumulate/rules/${encodeURIComponent(id)}/mode`, input, { headers: ORDER_HEADERS });

export const dryRunAccumulateRule = (id: string): Promise<AccumulateRun> =>
  sendJson<AccumulateRun>("POST", `/api/accumulate/rules/${encodeURIComponent(id)}/dry-run`, "{}");

export const updateAccumulateSettings = (input: AccumulateSettingsInput): Promise<AccumulateSettings> =>
  putJson<AccumulateSettings>("/api/accumulate/settings", input);

export function fetchAccumulateRuns(query: AccumulateRunsQuery = {}, signal?: AbortSignal): Promise<AccumulateRunsPage> {
  const params = new URLSearchParams();
  if (query.rule !== undefined && query.rule !== "") params.set("rule", query.rule);
  if (query.outcome !== undefined) params.set("outcome", query.outcome);
  if (query.before !== undefined) params.set("before", String(query.before));
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const suffix = params.toString();
  return getJson<AccumulateRunsPage>(`/api/accumulate/runs${suffix === "" ? "" : `?${suffix}`}`, signal);
}
