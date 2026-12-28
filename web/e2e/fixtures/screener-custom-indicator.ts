import type { CustomIndicator } from "../../src/api/generated/CustomIndicator";
import type { Screen } from "../../src/api/generated/Screen";
import type { ScreenerResult } from "../../src/api/generated/ScreenerResult";
import type { Scenario } from "../harness";
import { resultRows } from "./screener";

export const BREAKOUT_SOURCE = 'n = param(20, 2, 200, label="기간")\n평균 = sma(close, n)\n매수신호 = close > 평균\nplot(평균, "평균선")';

export const BREAKOUT: CustomIndicator = { id: "breakout", name: "돌파 지표", source: BREAKOUT_SOURCE, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };

export const breakoutScreen = (period: "D" | "5m" = "D"): Screen => ({
  id: "custom",
  name: "내 지표 검색",
  markets: [],
  exclude: [],
  conditions: [{ kind: "custom_indicator", period, recentBars: 3, indicatorId: BREAKOUT.id, output: { from: "variable", name: "매수신호" }, test: { kind: "holds" } }],
});

export function signalledResult(at?: number): ScreenerResult {
  const base = resultRows([["110030", "가상분할", "2026-11-06"]], { asOf: "2026-11-09", universe: 2600 });
  const period = at === undefined ? "D" : "5m";
  return {
    ...base,
    ...(at === undefined ? {} : { excluded: { ...base.excluded, minuteUncovered: 1360 }, minuteBasis: { session: "open", periods: [{ period: "5m", barStart: at, confirmed: true }] } }),
    rows: [{ ...base.rows[0]!, ...(at === undefined ? {} : { matchedAt: at }), signals: [{ name: "매수신호", period, date: at === undefined ? "2026-11-06" : "2026-11-09", ...(at === undefined ? {} : { at }) }] }],
  };
}

export function indicatorLibrary(scenario: Scenario, ...initial: CustomIndicator[]): Map<string, CustomIndicator> {
  const held = new Map(initial.map((document) => [document.id, document]));
  scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [...held.values()] }));
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/").at(-1)!);
    if (request.method() === "DELETE") {
      held.delete(id);
      return { status: 204 };
    }
    const document = { ...request.postDataJSON(), updatedAt: 1 } as CustomIndicator;
    held.set(id, document);
    return { body: document };
  });
  return held;
}
