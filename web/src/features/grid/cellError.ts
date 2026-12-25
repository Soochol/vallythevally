import type { ApiErrorReason } from "../../api/generated/ApiErrorReason";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ApiRequestError } from "../../api/http";
import { RETRY_JITTER_MS } from "../../api/retry";
import { causeText, keptBarsLine, manualActionDetail, neutralFailureDetail, serverSecondsNow, shownFailureDetail } from "../../api/outage/upstreamOutage";
import { object } from "../../lib/josa";

const AUTO_RELOAD_REASONS: readonly (ApiErrorReason | null)[] = ["rate_limited", "account_read_limit"];
export const MAX_AUTO_RELOAD_WAIT_MS = 60_000;

export function retryWaitMs(error: ApiRequestError, nowMs: number): number | null {
  if (error.manualActionRequired || error.retryAt === null) return null;
  const wait = Math.max(0, error.retryAt * 1000 - nowMs);
  return wait <= MAX_AUTO_RELOAD_WAIT_MS ? wait : null;
}

export function reloadsAutomatically(error: ApiRequestError): boolean {
  return error.code !== "network" && AUTO_RELOAD_REASONS.includes(error.reason);
}

export function autoReloadDelayMs(error: ApiRequestError, nowMs: number, random: () => number = Math.random): number | null {
  const wait = retryWaitMs(error, nowMs);
  return wait === null || !reloadsAutomatically(error) ? null : wait + Math.floor(random() * RETRY_JITTER_MS);
}

export type CellAction = "search" | "retry" | "systemSettings";

export interface CellErrorView {
  title: string;
  detail: string | null;
  actions: readonly CellAction[];
}

export function cellErrorView(error: ApiRequestError, symbol: SymbolCode, now: UnixSeconds = serverSecondsNow(), retrying = true): CellErrorView {
  if (error.code === "unknown_symbol") {
    return { title: `종목 ${object(symbol)} 찾을 수 없습니다`, detail: "상장 폐지되었거나 코드가 바뀌었을 수 있습니다.", actions: ["search"] };
  }
  if (error.manualActionRequired) {
    return { title: "조회가 멈췄습니다", detail: manualActionDetail(error.reason), actions: ["systemSettings"] };
  }
  const cause = causeText(error, now, retrying);
  if (cause) return { title: cause.title, detail: cause.detail, actions: ["retry"] };
  return { title: "차트를 불러오지 못했습니다", detail: shownFailureDetail(error, now), actions: ["retry"] };
}

export interface KeptBarsView {
  text: string;
  retry: boolean;
}

export function keptBarsView(error: ApiRequestError, symbol: SymbolCode, now: UnixSeconds = serverSecondsNow(), retrying = true): KeptBarsView {
  return { text: keptBarsLine(error, now, retrying), retry: cellErrorView(error, symbol, now).actions.includes("retry") };
}

export interface OlderErrorView {
  text: string;
  retry: boolean;
}

export function olderErrorView(error: ApiRequestError, symbol: SymbolCode, now: UnixSeconds = serverSecondsNow()): OlderErrorView {
  const detail = error.manualActionRequired ? "조회가 멈췄습니다" : neutralFailureDetail(error, now);
  return { text: `과거 봉을 받지 못했습니다. ${detail}`, retry: cellErrorView(error, symbol, now).actions.includes("retry") };
}
