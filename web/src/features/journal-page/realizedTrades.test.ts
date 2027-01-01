import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { describe, expect, test } from "vitest";
import type { RealizedDaySale } from "../../api/realizedSales";
import { aggregateSummary, buildRoundTrips } from "./journalEngine";
import { EMPTY_FILTERS, type StoredExecutionRecord } from "./journalTypes";
import { mergedSale, symbolRows } from "./symbolRows";
import { openSales, salePnl, salesMatchingFilters, summaryWithSales, withRealizedCosts } from "./realizedTrades";

const fill = (orderNo: string, side: "buy" | "sell", quantity: number, price: number, time: string): StoredExecutionRecord => ({
  orderNo, code: "005930", name: "삼성전자", side, quantity, price, time, venue: "krx", mfePct: null, maePct: null, fillAt: null,
});
const sale = (day: string, qty: number, code = "005930"): RealizedDaySale => ({
  day, code, name: code === "005930" ? "삼성전자" : "SK하이닉스", qty, buyAmt: qty * 70_000, sellAmt: qty * 72_000, fee: qty * 20, tax: qty * 144,
});

describe("키움 실현손익과 체결로 만든 거래 합치기", () => {
  test("여러 날에 걸쳐 판 거래는 날마다 판 금액 비율만큼 실제 수수료와 세금을 받는다", () => {
    const trades = buildRoundTrips([
      { day: "2026-12-10", executions: [fill("B1", "buy", 10, 70_000, "09:05:00"), fill("S1", "sell", 4, 72_000, "10:00:00")] },
      { day: "2026-12-11", executions: [fill("S2", "sell", 6, 72_000, "10:00:00"), fill("B2", "buy", 6, 70_000, "11:00:00"), fill("S3", "sell", 6, 72_000, "12:00:00")] },
    ], WEEKDAY_CALENDAR);
    const costed = withRealizedCosts(trades, [sale("2026-12-10", 4), sale("2026-12-11", 12)]);
    expect(costed.map(({ fee, tax, net }) => [fee, tax, net])).toEqual([[200, 1_440, 18_360], [120, 864, 11_016]]);
  });

  test("판 날 하나라도 실현손익이 없으면 어림한 비용을 그대로 둔다", () => {
    const trades = buildRoundTrips([
      { day: "2026-12-10", executions: [fill("B1", "buy", 10, 70_000, "09:05:00"), fill("S1", "sell", 4, 72_000, "10:00:00")] },
      { day: "2026-12-11", executions: [fill("S2", "sell", 6, 72_000, "10:00:00")] },
    ], WEEKDAY_CALENDAR);
    expect(withRealizedCosts(trades, [sale("2026-12-11", 6)])).toEqual(trades);
  });

  test("체결을 받기 전과 일부만 받았을 때와 다 받은 뒤의 순손익이 같다", () => {
    const sales = [sale("2026-12-10", 5), sale("2026-12-11", 10)];
    const today = { day: "2026-12-11", executions: [fill("B2", "buy", 10, 70_000, "09:05:00"), fill("S2", "sell", 10, 72_000, "10:00:00")] };
    const before = { day: "2026-12-10", executions: [fill("B1", "buy", 5, 70_000, "09:05:00"), fill("S1", "sell", 5, 72_000, "10:00:00")] };
    const nets = [[], [today], [before, today]].map((history) => {
      const trades = withRealizedCosts(buildRoundTrips(history, WEEKDAY_CALENDAR), sales);
      const open = openSales(trades, sales);
      return [open.length, summaryWithSales(aggregateSummary(trades, true), open, true).net];
    });
    const net = 15 * (72_000 - 70_000 - 164);
    expect(nets).toEqual([[2, net], [1, net], [0, net]]);
  });

  test("같은 날 일부만 거래로 묶였으면 남은 수량과 금액만 매도로 남는다", () => {
    const sales = [sale("2026-12-11", 10)];
    const trades = withRealizedCosts(buildRoundTrips([{ day: "2026-12-11", executions: [fill("B1", "buy", 4, 70_000, "09:05:00"), fill("S1", "sell", 4, 72_000, "10:00:00")] }], WEEKDAY_CALENDAR), sales);
    expect(openSales(trades, sales)).toEqual([{ ...sale("2026-12-11", 6), key: "2026-12-11|005930" }]);
  });

  test("거래의 성질로 거르면 매도를 숨기고 종목과 날짜로는 거른다", () => {
    const open = openSales([], [sale("2026-12-10", 1), sale("2026-12-11", 1, "000660")]);
    const daysOf = (...args: [Partial<typeof EMPTY_FILTERS>, "all" | "swing"]) => salesMatchingFilters(open, { ...EMPTY_FILTERS, ...args[0] }, args[1]).map(({ day }) => day);
    expect(daysOf({}, "all")).toEqual(["2026-12-10", "2026-12-11"]);
    expect(daysOf({ sym: "000660" }, "all")).toEqual(["2026-12-11"]);
    expect(daysOf({ day: "2026-12-10" }, "all")).toEqual(["2026-12-10"]);
    expect(daysOf({ slot: 1 }, "all")).toEqual([]);
    expect(daysOf({}, "swing")).toEqual([]);
  });

  test("같은 종목의 거래와 아직 묶지 못한 매도는 한 줄로 합친다", () => {
    const sales = [sale("2026-12-09", 1), sale("2026-12-10", 1), sale("2026-12-11", 1)];
    const trades = withRealizedCosts(buildRoundTrips([{ day: "2026-12-10", executions: [fill("B1", "buy", 1, 70_000, "09:05:00"), fill("S1", "sell", 1, 72_000, "10:00:00")] }], WEEKDAY_CALENDAR), sales);
    const open = openSales(trades, sales);
    const rows = symbolRows(trades, open, "time", -1, true);
    expect(rows.map(({ code, trades: own, sales: waiting }) => [code, own.length, waiting.map(({ day }) => day)])).toEqual([[trades[0]!.code, 1, ["2026-12-09", "2026-12-11"]]]);
    expect(rows[0]!.net).toBe(trades[0]!.net + open.reduce((sum, each) => sum + salePnl(each, true), 0));
    expect(mergedSale(open)).toMatchObject({ day: "2026-12-11", qty: 2 });
  });
});
