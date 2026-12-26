import { expect, test } from "vitest";
import type { BacktestTrace } from "../../api/generated/BacktestTrace";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { tradePoints } from "./TraceChart";

const trace: BacktestTrace = { code: "005930", name: "삼성전자", period: "1D", bars: ["2025-01-02", "2025-01-03", "2025-01-06"].map((date) => ({ date, open: 1, high: 2, low: 1, close: 2 })), plots: [] };

const trade = (entryDate: string, entryPrice: number, exitDate: string | null, exitPrice: number | null): BacktestTrade => ({ code: "005930", name: "삼성전자", entryDate, entryPrice, quantity: 1, exitDate, exitPrice, profit: null, returnPct: null, reason: null, label: null, barsHeld: 1, mfePct: 0, maePct: 0 });

test("고른 매매는 산 날·판 날의 산 값·판 값에 이름표를 붙이고 다른 매매는 점만 둔다", () => {
  const focus = trade("2025-01-02", 1_298_000, "2025-01-06", 1_310_500);
  expect(tradePoints(trace, [focus, trade("2025-01-03", 100, null, null)], focus)).toEqual([
    { side: "buy", date: "2025-01-02", price: 1_298_000, label: "산 값 1,298,000", tone: "text" },
    { side: "buy", date: "2025-01-03", price: 100, label: null, tone: "text" },
    { side: "sell", date: "2025-01-06", price: 1_310_500, label: "판 값 1,310,500", tone: "up" },
  ]);
});

test("산 날과 판 날이 같아도 두 점을 낸다", () => {
  const focus = trade("2025-01-03", 100, "2025-01-03", 105);
  expect(tradePoints(trace, [focus], focus).map((point) => [point.side, point.date, point.price])).toEqual([["buy", "2025-01-03", 100], ["sell", "2025-01-03", 105]]);
});

test("봉이 없는 날의 점은 내지 않는다", () => {
  const focus = trade("2024-12-30", 100, "2025-01-02", 105);
  expect(tradePoints(trace, [focus], focus).map((point) => point.side)).toEqual(["sell"]);
});

test("판 점은 고른 매매가 아니라 저마다의 손익 색을 갖는다", () => {
  const winner = { ...trade("2025-01-02", 100, "2025-01-03", 120), returnPct: 20 };
  const loser = { ...trade("2025-01-03", 100, "2025-01-06", 80), returnPct: -20 };
  const tones = tradePoints(trace, [winner, loser], winner).map((point) => [point.side, point.price, point.tone]);
  expect(tones).toEqual([
    ["buy", 100, "text"],
    ["sell", 120, "up"],
    ["buy", 100, "text"],
    ["sell", 80, "down"],
  ]);
});
