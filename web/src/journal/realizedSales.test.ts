import { describe, expect, test } from "vitest";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { addDays } from "./historyPlan";
import { missesSoldDay, realizedWindows } from "./realizedSales";

const TODAY = "2026-12-24";

describe("실현손익을 물을 기간 나누기", () => {
  test("이번 달은 오늘까지 90일 한 번으로 묻는다", () => {
    expect(realizedWindows("kiwoom:1", ["2026-11-17", "2026-12-31"], TODAY)).toEqual([["2026-09-26", TODAY]]);
  });

  test("전체는 400일을 빈틈없이 90일씩 나눈다", () => {
    const windows = realizedWindows("kiwoom:1", null, TODAY);
    expect(windows).toHaveLength(5);
    expect(windows.map(([from]) => addDays(from, 89))).toEqual(windows.map(([, to]) => to));
    expect(windows.slice(1).map(([, to]) => addDays(to, 1))).toEqual(windows.slice(0, -1).map(([from]) => from));
    expect(windows[4]![0] <= addDays(TODAY, -399)).toBe(true);
  });

  test("지난 기간은 겹치는 창만 묻고 키움이 아니면 묻지 않는다", () => {
    expect(realizedWindows("kiwoom:1", ["2026-06-01", "2026-06-30"], TODAY)).toEqual([["2026-06-28", "2026-09-25"], ["2026-03-30", "2026-06-27"]]);
    expect(realizedWindows("kis:1", null, TODAY)).toEqual([]);
  });
});

test("받은 체결의 매도가 실현손익에 없으면 알리고 오늘 매도와 산 체결은 따지지 않는다", () => {
  const fill = (side: "buy" | "sell"): TradingExecution => ({ orderNo: "1", code: "005930", name: "삼성전자", side, quantity: 1, price: 70_000, time: "10:00:00", venue: "krx" });
  const sale = { day: "2026-12-10", code: "005930", name: "삼성전자", qty: 1, buyAmt: 69_000, sellAmt: 70_000, fee: 20, tax: 140 };
  const windows = realizedWindows("kiwoom:1", ["2026-12-01", "2026-12-31"], TODAY);
  const misses = (sales: readonly (typeof sale)[], day: string, side: "buy" | "sell") => missesSoldDay(sales, new Map([[day, [fill(side)]]]), windows, TODAY);
  expect(misses([], "2026-12-10", "sell")).toBe(true);
  expect(misses([sale], "2026-12-10", "sell")).toBe(false);
  expect(misses([], "2026-12-10", "buy")).toBe(false);
  expect(misses([], TODAY, "sell")).toBe(false);
});
