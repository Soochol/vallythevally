import type { MoveReasonDirection } from "../src/api/generated/MoveReasonDirection";
import type { MoveReasonHistory } from "../src/api/generated/MoveReasonHistory";
import type { MoveReasonHistoryDay } from "../src/api/generated/MoveReasonHistoryDay";
import type { MoveReasonHistoryMove } from "../src/api/generated/MoveReasonHistoryMove";
import { formatBarTime } from "../src/lib/time";
import type { Scenario } from "./harness";

export const isMoveReasonHistory = (url: URL) => /^\/api\/symbols\/[^/]+\/move-reasons\/history$/.test(url.pathname);

export const historyRequests = (scenario: Scenario): URL[] =>
  scenario.requests.map((request) => new URL(request.url())).filter(isMoveReasonHistory);

export const listRequests = (scenario: Scenario): URL[] =>
  historyRequests(scenario).filter((url) => url.searchParams.get("limit") === "30");

export function tradingDates(scenario: Scenario, symbol: string, count: number): string[] {
  const { bars } = scenario.market.page({ symbol, period: "D" });
  return bars.slice(-count).map((bar) => formatBarTime(bar.t, "D")).toReversed();
}

export function movedOn(date: string, direction: MoveReasonDirection, reason: string, peakChangePct = direction === "up" ? 8.4 : -6.2): MoveReasonHistoryMove {
  const since = Date.parse(`${date}T09:41:00+09:00`) / 1000;
  return { direction, peakChangePct, reasons: [{ since, heldSecs: 3_600, detail: { kind: "news", reason, press: "이데일리", articleTime: "09:40:00", title: reason } }] };
}

export const historyDay = (date: string, direction: MoveReasonDirection, reason = `${date} 이유`): MoveReasonHistoryDay => ({
  date,
  moves: [movedOn(date, direction, reason)],
});

export function serveMoveReasonHistory(scenario: Scenario, days: readonly MoveReasonHistoryDay[]): void {
  scenario.on(isMoveReasonHistory, (request) => {
    const url = new URL(request.url());
    const before = url.searchParams.get("before");
    const page = days
      .filter((day) => before === null || day.date.replaceAll("-", "") < before)
      .slice(0, Number(url.searchParams.get("limit")));
    return { body: { symbol: decodeURIComponent(url.pathname.split("/")[3] ?? ""), days: page } satisfies MoveReasonHistory };
  });
}
