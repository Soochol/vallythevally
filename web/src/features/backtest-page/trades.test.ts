import { expect, test } from "vitest";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { DEFAULT_VIEW, pageOf, reasonCounts, reasonText, sortedBy, tradeKey, viewTrades } from "./trades";

function trade(code: string, entryDate: string, exitDate: string | null, returnPct: number | null, reason: BacktestTrade["reason"], barsHeld: number, label: string | null = null): BacktestTrade {
  return { code, name: code, entryDate, entryPrice: 100, quantity: 10, exitDate, exitPrice: exitDate ? 100 : null, profit: null, returnPct, reason, label, barsHeld, mfePct: 0, maePct: 0 };
}

const TRADES = [
  trade("C", "2024-03-04", null, null, null, 2),
  trade("A", "2024-02-01", "2024-03-02", -5, "stop_loss", 20),
  trade("B", "2024-01-10", "2024-01-20", 8, "signal", 7, "20일선 이탈"),
  trade("D", "2024-01-05", "2024-01-08", 3, "take_profit", 3),
];

const codes = (list: BacktestTrade[]) => list.map((t) => t.code);

test("기본 보기는 진입이 늦은 순이고, 같은 열을 다시 누르면 방향만 바뀌며 새 열은 그 열의 첫 방향을 쓴다", () => {
  expect(codes(viewTrades(TRADES, null, DEFAULT_VIEW))).toEqual(["C", "A", "B", "D"]);
  const ascending = sortedBy(DEFAULT_VIEW, "entry");
  expect(ascending).toEqual({ reason: null, sort: "entry", descending: false });
  expect(codes(viewTrades(TRADES, null, ascending))).toEqual(["D", "B", "A", "C"]);
  expect(sortedBy(DEFAULT_VIEW, "name")).toEqual({ reason: null, sort: "name", descending: false });
  expect(sortedBy(DEFAULT_VIEW, "held").descending).toBe(true);
});

test("수익률·청산일·청산 사유가 없는 보유 중 거래는 그 열로 정렬할 때 정렬 방향과 상관없이 맨 뒤에 둔다", () => {
  const best = sortedBy(DEFAULT_VIEW, "return");
  expect(codes(viewTrades(TRADES, null, best))).toEqual(["B", "D", "A", "C"]);
  expect(codes(viewTrades(TRADES, null, sortedBy(best, "return")))).toEqual(["A", "D", "B", "C"]);
  expect(codes(viewTrades(TRADES, null, sortedBy(DEFAULT_VIEW, "exit")))).toEqual(["A", "B", "D", "C"]);
  expect(codes(viewTrades(TRADES, null, sortedBy(DEFAULT_VIEW, "held")))).toEqual(["A", "B", "D", "C"]);
  const byReason = sortedBy(DEFAULT_VIEW, "reason");
  expect(codes(viewTrades(TRADES, null, byReason))).toEqual(["B", "A", "D", "C"]);
  expect(codes(viewTrades(TRADES, null, sortedBy(byReason, "reason")))).toEqual(["D", "A", "B", "C"]);
});

test("청산 사유와 달로 함께 거르고, 사유별 건수는 정해진 순서로 있는 것만 센다", () => {
  expect(reasonCounts(TRADES).map((c) => [c.key, c.label, c.count])).toEqual([
    ["signal", "신호", 1],
    ["stop_loss", "손절", 1],
    ["take_profit", "익절", 1],
    ["open", "보유 중", 1],
  ]);
  expect(codes(viewTrades(TRADES, null, { ...DEFAULT_VIEW, reason: "open" }))).toEqual(["C"]);
  expect(codes(viewTrades(TRADES, "2024-03", DEFAULT_VIEW))).toEqual(["C", "A"]);
  expect(codes(viewTrades(TRADES, "2024-03", { ...DEFAULT_VIEW, reason: "stop_loss" }))).toEqual(["A"]);
  expect(reasonText(TRADES[2]!)).toBe("20일선 이탈");
  expect(reasonText(TRADES[0]!)).toBe("—");
});

test("고른 거래가 있는 쪽을 찾고, 같은 날 나눠 판 거래도 서로 다른 거래로 본다", () => {
  const many = Array.from({ length: 120 }, (_, i) => trade(`S${i}`, `2024-01-${String((i % 28) + 1).padStart(2, "0")}`, null, null, null, 1));
  expect(pageOf(many, many[75]!, 50)).toBe(1);
  expect(pageOf(many, null, 50)).toBeNull();
  expect(pageOf(many, trade("X", "2024-01-01", null, null, null, 1), 50)).toBeNull();
  const half = trade("A", "2024-02-01", "2024-02-05", 4, "take_profit", 4);
  expect(tradeKey(half)).not.toBe(tradeKey(TRADES[1]!));
  const first = { ...trade("A", "2024-01-02", "2024-01-03", 10, "take_profit", 1), quantity: 50, exitPrice: 110 };
  const second = { ...first, exitPrice: 120, returnPct: 20 };
  expect(tradeKey(first)).not.toBe(tradeKey(second));
});
