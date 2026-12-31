import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUpdating, msUntilStatusTurns } from "../lib/screener";
import type { Condition } from "./generated/Condition";
import type { ConditionCode } from "./generated/ConditionCode";
import type { LiveToken } from "./generated/LiveToken";
import type { Revision } from "./generated/Revision";
import type { Screen } from "./generated/Screen";
import type { ScreenerHistoryRefusal } from "./generated/ScreenerHistoryRefusal";
import type { ScreenerHistoryRefused } from "./generated/ScreenerHistoryRefused";
import type { ScreenerHistoryRequest } from "./generated/ScreenerHistoryRequest";
import type { ScreenerHistoryResult } from "./generated/ScreenerHistoryResult";
import type { ScreenerLive } from "./generated/ScreenerLive";
import type { ScreenerLiveRequest } from "./generated/ScreenerLiveRequest";
import type { ScreenerResult } from "./generated/ScreenerResult";
import type { ScreenerStatus } from "./generated/ScreenerStatus";
import type { ScreenerUpdateRequest } from "./generated/ScreenerUpdateRequest";
import type { ScreenerFunnel } from "./generated/ScreenerFunnel";
import type { ScreenerFunnelRequest } from "./generated/ScreenerFunnelRequest";
import type { ScreenerLines } from "./generated/ScreenerLines";
import type { ScreenerLinesRequest } from "./generated/ScreenerLinesRequest";
import type { Screens } from "./generated/Screens";
import { ApiRequestError, getJson, putJson, responseError, sendJson } from "./http";
import { withReadableUpdateError } from "./readableErrorBodies";
import { rereadOnReturn } from "./rereadOnReturn";

const SCREENS_KEY = ["screens"] as const;
const STATUS_KEY = ["screener", "status"] as const;

export class ScreenerHistoryRefusedError extends ApiRequestError {
  readonly refused: readonly ScreenerHistoryRefusal[];

  constructor(message: string, refused: readonly ScreenerHistoryRefusal[]) {
    super("bad_request", message, { reason: "unsupported" });
    this.name = "ScreenerHistoryRefusedError";
    this.refused = refused;
  }
}

function isRefusalEntry(value: unknown): value is ScreenerHistoryRefusal {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { target?: unknown; reason?: unknown };
  if (typeof candidate.reason !== "string" || typeof candidate.target !== "object" || candidate.target === null) return false;
  const target = candidate.target as { kind?: unknown; exclude?: unknown; index?: unknown };
  if (target.kind === "exclude") return typeof target.exclude === "string";
  if (target.kind === "condition") return typeof target.index === "number";
  return false;
}

async function parseHistoryRefused(res: Response): Promise<ScreenerHistoryRefusedError | null> {
  try {
    const body = (await res.clone().json()) as Partial<ScreenerHistoryRefused>;
    if (!Array.isArray(body.refused)) return null;
    const refused = body.refused.filter(isRefusalEntry);
    const message = typeof body.error?.message === "string" && body.error.message.trim() !== ""
      ? body.error.message
      : "과거 실행에서 쓸 수 없는 조건이 있습니다";
    return new ScreenerHistoryRefusedError(message, refused);
  } catch {
    return null;
  }
}

export const runScreen = (screen: Screen) => sendJson<ScreenerResult>("POST", "/api/screener/run", JSON.stringify(screen));
export const fetchConditionCode = (condition: Condition, signal?: AbortSignal) => sendJson<ConditionCode>("POST", "/api/screener/condition-code", JSON.stringify(condition), { signal });

export async function runScreenHistory(req: ScreenerHistoryRequest, signal?: AbortSignal): Promise<ScreenerHistoryResult> {
  let res: Response;
  try {
    res = await fetch("/api/screener/history", {
      method: "POST",
      body: JSON.stringify(req),
      signal,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  if (res.status === 422) {
    const refused = await parseHistoryRefused(res);
    if (refused) throw refused;
  }
  if (!res.ok) throw await responseError(res);
  return (await res.json()) as ScreenerHistoryResult;
}

export const fetchFunnel = (request: ScreenerFunnelRequest, signal?: AbortSignal) => sendJson<ScreenerFunnel>("POST", "/api/screener/funnel", JSON.stringify(request), { signal });

export const DAY_LINE_CHUNK = 100;
export const fetchDayLines = (request: ScreenerLinesRequest) => sendJson<ScreenerLines>("POST", "/api/screener/lines", JSON.stringify(request));

export const pollScreenLive = (screen: Screen, known: LiveToken | null, signal?: AbortSignal) =>
  sendJson<ScreenerLive>("POST", "/api/screener/live", JSON.stringify({ screen, known } satisfies ScreenerLiveRequest), { signal });

export const screensQuery = queryOptions({ queryKey: SCREENS_KEY, queryFn: ({ signal }) => getJson<Screens>("/api/screens", signal), refetchOnWindowFocus: rereadOnReturn });

export const useScreens = () => useQuery(screensQuery);

export type SaveOutcome = { kind: "ok"; saved: Screens } | { kind: "stale"; latest: Screens };

export async function saveScreens(client: QueryClient, screens: Screen[], base: Revision): Promise<SaveOutcome> {
  try {
    const saved = await putJson<Screens>("/api/screens", { screens, revision: base + 1 } satisfies Screens);
    await client.cancelQueries({ queryKey: SCREENS_KEY });
    client.setQueryData(SCREENS_KEY, saved);
    return { kind: "ok", saved };
  } catch (e) {
    if (!(e instanceof ApiRequestError && e.code === "stale_revision")) throw e;
    return { kind: "stale", latest: await client.fetchQuery({ ...screensQuery, staleTime: 0 }) };
  }
}

export const screenerStatusQuery = (pollWhileUpdatingMs: number) =>
  queryOptions({
    queryKey: STATUS_KEY,
    queryFn: async ({ signal }) => withReadableUpdateError(await getJson<ScreenerStatus>("/api/screener/status", signal)),
    refetchInterval: (query) =>
      isUpdating(query.state.data) || query.state.data?.writer?.state === "updating"
        ? pollWhileUpdatingMs
        : msUntilStatusTurns(Date.now()),
    refetchOnWindowFocus: true,
  });

export const useScreenerStatus = (pollWhileUpdatingMs: number) => useQuery(screenerStatusQuery(pollWhileUpdatingMs));

export function screenerCommands(client: QueryClient) {
  const command = async (path: string, body: string) => {
    const status = withReadableUpdateError(await sendJson<ScreenerStatus>("POST", path, body));
    await client.cancelQueries({ queryKey: STATUS_KEY });
    client.setQueryData(STATUS_KEY, status);
    void client.invalidateQueries({ queryKey: STATUS_KEY });
  };
  return {
    start: (full: boolean) => command("/api/screener/update", JSON.stringify({ full } satisfies ScreenerUpdateRequest)),
    cancel: () => command("/api/screener/update/cancel", "{}"),
    refresh: () => client.invalidateQueries({ queryKey: STATUS_KEY }),
  };
}

export const useUpdateCommands = () => screenerCommands(useQueryClient());
