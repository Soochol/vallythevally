import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { expect, test } from "vitest";
import { fillRuns } from "./fillRuns";
import { buildRoundTrips } from "./journalEngine";
import type { StoredExecutionRecord } from "./journalTypes";

const fill = (orderNo: string, side: "buy" | "sell", price: number): StoredExecutionRecord =>
  ({ orderNo, code: "005930", name: "삼성전자", side, quantity: 10, price, time: "10:00:00", venue: "krx", mfePct: null, maePct: null, fillAt: null });
const BOUGHT = { day: "2026-12-04", executions: [fill("B1", "buy", 70_000)] };
const SOLD = { day: "2026-12-08", executions: [fill("S1", "sell", 72_000)] };

test("사이의 평일을 받지 않았으면 산 체결과 판 체결을 한 거래로 묶지 않는다", () => {
  const runs = fillRuns([SOLD, BOUGHT], new Set(["2026-12-04", "2026-12-08"]));
  expect(runs).toEqual([[BOUGHT], [SOLD]]);
  expect(runs.flatMap((run) => buildRoundTrips(run, WEEKDAY_CALENDAR))).toEqual([]);
});

test("사이의 평일을 받았으면 주말을 건너 한 거래로 묶는다", () => {
  const runs = fillRuns([SOLD, BOUGHT], new Set(["2026-12-04", "2026-12-07", "2026-12-08"]));
  expect(runs.flatMap((run) => buildRoundTrips(run, WEEKDAY_CALENDAR))).toHaveLength(1);
});
