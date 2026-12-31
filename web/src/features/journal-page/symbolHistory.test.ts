import { expect, test } from "vitest";
import { codeOfSelection, daysAroundSales, openingBuyDay } from "./symbolHistory";
import type { JournalFill, JournalTrade } from "./journalTypes";

test("판 날 앞뒤만 받고, 겹치는 날은 합치고, 이미 받는 기간은 뺀다", () => {
  expect(daysAroundSales(["2026-06-10", "2026-06-20", "2026-12-24"], 14, "2026-01-01", ["2026-12-14", "2026-12-31"])).toEqual([
    ["2026-05-27", "2026-06-20"],
    ["2026-12-10", "2026-12-13"],
  ]);
  expect(daysAroundSales(["2026-01-05", "2025-12-01"], 14, "2026-01-01", null)).toEqual([["2026-01-01", "2026-01-05"]]);
  expect(daysAroundSales([], 14, "2026-01-01", null)).toEqual([]);
});

test("고른 것에서 종목코드를 읽는다", () => {
  expect(codeOfSelection({ kind: "symbol", code: "005930", held: false })).toBe("005930");
  expect(codeOfSelection({ kind: "trade", id: "005930:2026-12-23:B1:0" })).toBe("005930");
  expect(codeOfSelection({ kind: "group", key: "2026-12-23|005930" })).toBe("005930");
  expect(codeOfSelection(null)).toBeNull();
});

test("호가 복기는 고른 기간에서 마지막으로 산 날에 열리고, 그 기간에 산 날이 없으면 가장 최근에 산 날에 열린다", () => {
  const fill = (side: "buy" | "sell", day: string): JournalFill => ({ side, day, minutes: 600, timeLabel: "10:00", price: 1, qty: 1, orderNo: day, fillAt: null });
  const trades = [
    { buys: [fill("buy", "2026-11-18")], sells: [fill("sell", "2026-11-18")] },
    { buys: [fill("buy", "2026-12-23")], sells: [fill("sell", "2026-12-28")] },
  ] as unknown as JournalTrade[];
  expect(openingBuyDay(trades, ["2026-11-01", "2026-11-30"])).toBe("2026-11-18");
  expect(openingBuyDay(trades, ["2026-12-28", "2026-12-31"])).toBe("2026-12-23");
  expect(openingBuyDay([], ["2026-12-28", "2026-12-31"])).toBeNull();
});
