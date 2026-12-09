import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { balanceAfterNotice, detailOf, fillOf, type NoticeOrder, noticesOf, ORDER_NOTICE_LIVE_MS, openAfterNotice } from "./orderLive";
import { openOrder } from "./orderTestHarness";
import { statusOfFill } from "./statusText";

afterEach(() => vi.useRealTimers());

const noticed = (orderNo: string, state: NoticeOrder["state"], remainingQuantity: number, originalOrderNo?: string): NoticeOrder =>
  ({ orderNo, symbol: "005930", side: "buy", price: { kind: "limit", price: 70_100 }, quantity: 10, remainingQuantity, state, ...(originalOrderNo === undefined ? {} : { originalOrderNo }) });

const rows = (orders: readonly TradingOpenOrder[]) => orders.map((order) => [order.orderNo, order.price, order.openQuantity]);

test("정정 확인은 원주문을 빼고 새 주문을 넣으며, 거부는 그 번호만 뺀다", () => {
  const resting = [openOrder("0000001", "buy", 70_000, 10)];
  expect(rows(openAfterNotice(resting, noticed("0000002", "amended", 10, "0000001")))).toEqual([["0000002", 70_100, 10]]);
  expect(rows(openAfterNotice(resting, noticed("0000002", "rejected", 10, "0000001")))).toEqual([["0000001", 70_000, 10]]);
  expect(rows(openAfterNotice(resting, noticed("0000001", "rejected", 10)))).toEqual([]);
  expect(rows(openAfterNotice(resting, noticed("0000001", "cancelled", 0)))).toEqual([]);
});

test("잔고 알림은 그 종목의 수량·가능 수량·단가만 덮고, 0주면 빼며, 처음 보는 종목은 넣는다", () => {
  const balance: TradingBalance = { accountRef: "a", holdings: [{ code: "005930", name: "삼성전자", quantity: 3, sellableQuantity: 3, averagePrice: 69_000, currentPrice: 70_000, evaluationProfit: 3_000, profitRateCenti: 145 }], creditHoldings: [], totalPurchase: 207_000, totalEvaluation: 210_000, totalProfit: 3_000 };
  const bought = balanceAfterNotice(balance, { symbol: "005930", quantity: 5, sellableQuantity: 4, averagePrice: 69_400 });
  expect(bought.holdings[0]).toMatchObject({ name: "삼성전자", quantity: 5, sellableQuantity: 4, averagePrice: 69_400, evaluationProfit: 3_000 });
  expect(bought.totalPurchase).toBe(207_000);
  expect(balanceAfterNotice(balance, { symbol: "005930", quantity: 0, sellableQuantity: 0, averagePrice: 0 }).holdings).toEqual([]);
  expect(balanceAfterNotice(balance, { symbol: "000660", quantity: 2, sellableQuantity: 2, averagePrice: 100 }).holdings.map((holding) => holding.code)).toEqual(["005930", "000660"]);
});

test("체결가가 없는 알림은 주문가를 체결가처럼 보이지 않는다", () => {
  const fill = fillOf(noticed("0000001", "filled", 4))!;

  expect(fill).toEqual({ report: { orderNo: "0000001", code: "005930", side: "buy", price: 0, filledQuantity: 6, remaining: 4 }, cumulativeQuantity: 6 });
  expect(statusOfFill(fill.report).text).toBe("체결 · 매수 6 · 남음 4");
  expect(fillOf({ ...noticed("0000001", "filled", 4), fillPrice: 69_900 }, 2)).toMatchObject({ report: { price: 69_900, filledQuantity: 2 }, cumulativeQuantity: 6 });
});

test("상세가 없는 알림은 상세로 읽지 않는다", () => {
  expect(detailOf(undefined)).toBeNull();
  expect(detailOf({ type: "order_changed" })).toBeNull();
  expect(detailOf({ type: "balance_changed" })).toBeNull();
});

test("상세 알림을 받은 계좌만 잠시 살아 있다고 보고, 끝난 주문번호를 기억한다", () => {
  vi.useFakeTimers();
  const notices = noticesOf(new QueryClient());
  const keys = { open: ["open"], balance: ["balance"] };
  expect(notices.live("a")).toBe(false);

  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 0) }, keys);

  expect(notices.live("a")).toBe(true);
  expect(notices.live("b")).toBe(false);
  expect(notices.finished("a", "0000001")).toBe(true);
  expect(notices.finished("b", "0000001")).toBe(false);
  vi.advanceTimersByTime(ORDER_NOTICE_LIVE_MS);
  expect(notices.live("a")).toBe(false);
});
