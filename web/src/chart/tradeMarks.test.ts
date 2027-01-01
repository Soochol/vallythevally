import { expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import { kstMidnightUnix } from "../replay/replayModel";
import { type OwnTrade, placeTradeMarks } from "./tradeMarks";

const day = (date: string, second = 0): number => kstMidnightUnix(date.replaceAll("-", "")) + second;
const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });
const trade = (t: number, side: OwnTrade["side"], quantity: number, price: number): OwnTrade => ({ t, side, quantity, price });
const NINE = 9 * 3600;

test("일봉은 같은 날 체결을 매수와 매도로 나눠 더한다", () => {
  const bars = ["2026-11-05", "2026-11-06", "2026-11-09"].map((date) => bar(day(date)));
  const marks = placeTradeMarks(bars, "D", [
    trade(day("2026-11-06", NINE), "buy", 10, 100),
    trade(day("2026-11-06", NINE + 60), "buy", 30, 200),
    trade(day("2026-11-06", NINE + 90), "sell", 5, 300),
  ]);
  expect(marks).toEqual([
    { index: 1, t: bars[1]!.t, side: "buy", quantity: 40, amount: 7_000 },
    { index: 1, t: bars[1]!.t, side: "sell", quantity: 5, amount: 1_500 },
  ]);
});

test("주봉은 그 주 안의 체결을 한 봉에 둔다", () => {
  const bars = ["2026-11-02", "2026-11-09"].map((date) => bar(day(date)));
  expect(placeTradeMarks(bars, "W", [trade(day("2026-11-06", NINE), "buy", 1, 100)]).map(({ index }) => index)).toEqual([0]);
});

test("분봉은 체결 시각이 든 봉에만 두고 봉이 없는 시각은 뺀다", () => {
  const bars = [0, 300, 900].map((second) => bar(day("2026-11-09", NINE + second)));
  const at = (second: number) => trade(day("2026-11-09", NINE + second), "buy", 1, 100);
  expect(placeTradeMarks(bars, "5m", [at(299), at(300), at(700), at(1_200)]).map(({ index, quantity }) => [index, quantity])).toEqual([[0, 1], [1, 1]]);
});

test("받은 봉보다 앞선 체결은 표시하지 않는다", () => {
  expect(placeTradeMarks([bar(day("2026-11-09"))], "D", [trade(day("2026-11-06", NINE), "buy", 1, 100)])).toEqual([]);
});
