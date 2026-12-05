import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ApiRequestError } from "../../api/http";
import { causeText, isVendorFailure, keptBarsLine, manualActionDetail, neutralFailureDetail, serverSecondsNow } from "../status/upstreamOutage";

export type CellAction = "search" | "retry" | "systemSettings";

export interface CellErrorView {
  title: string;
  detail: string | null;
  actions: readonly CellAction[];
}

export function cellErrorView(error: ApiRequestError, symbol: SymbolCode, now: UnixSeconds = serverSecondsNow()): CellErrorView {
  if (error.code === "unknown_symbol") {
    return { title: `종목 ${symbol}을 찾을 수 없습니다`, detail: "상장 폐지되었거나 코드가 바뀌었을 수 있습니다.", actions: ["search"] };
  }
  if (error.manualActionRequired) {
    return { title: "조회가 멈췄습니다", detail: manualActionDetail(error.reason), actions: ["systemSettings"] };
  }
  const cause = causeText(error, now);
  if (cause) return { title: cause.title, detail: cause.detail, actions: ["retry"] };
  return { title: "차트를 불러오지 못했습니다", detail: isVendorFailure(error) ? neutralFailureDetail(error, now) : error.message, actions: ["retry"] };
}

export interface KeptBarsView {
  text: string;
  retry: boolean;
}

export function keptBarsView(error: ApiRequestError, symbol: SymbolCode, now: UnixSeconds = serverSecondsNow()): KeptBarsView {
  return { text: keptBarsLine(error, now), retry: cellErrorView(error, symbol, now).actions.includes("retry") };
}

export interface OlderErrorView {
  text: string;
  retry: boolean;
}

export function olderErrorView(error: ApiRequestError, symbol: SymbolCode, now: UnixSeconds = serverSecondsNow()): OlderErrorView {
  const detail = error.manualActionRequired ? "조회가 멈췄습니다" : neutralFailureDetail(error, now);
  return { text: `과거 봉을 받지 못했습니다. ${detail}`, retry: cellErrorView(error, symbol, now).actions.includes("retry") };
}
