import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { AccountUpdateOrder } from "../../api/generated/contract/AccountUpdateOrder";
import type { AccountUpdateOrderState } from "../../api/generated/contract/AccountUpdateOrderState";
import type { TradingOpenOrders } from "../../api/generated/TradingOpenOrders";
import { balanceAfterNotice, detailOf, fillOf, noticesOf, ORDER_NOTICE_LIVE_MS, openAfterNotice } from "./orderLive";
import { PENDING_MEMORY_MS } from "./pendingWrites";
import { openOrder } from "./orderTestHarness";
import { statusOfFill } from "./statusText";

afterEach(() => vi.useRealTimers());

const noticed = (orderNo: string, state: AccountUpdateOrderState, remainingQuantity: number, originalOrderNo?: string, credit = false): AccountUpdateOrder =>
  ({ orderNo, symbol: "005930", side: "buy", price: { kind: "limit", price: 70_100 }, quantity: 10, remainingQuantity, state, credit, ...(originalOrderNo === undefined ? {} : { originalOrderNo }) });

const rows = (orders: readonly TradingOpenOrder[]) => orders.map((order) => [order.orderNo, order.price, order.openQuantity]);

test("정정 확인은 원주문을 빼고 새 주문을 넣으며, 거부는 그 번호만 뺀다", () => {
  const resting = [openOrder("0000001", "buy", 70_000, 10)];
  expect(rows(openAfterNotice(resting, noticed("0000002", "amended", 10, "0000001")))).toEqual([["0000002", 70_100, 10]]);
  expect(rows(openAfterNotice(resting, noticed("0000002", "rejected", 10, "0000001")))).toEqual([["0000001", 70_000, 10]]);
  expect(rows(openAfterNotice(resting, noticed("0000001", "rejected", 10)))).toEqual([]);
  expect(rows(openAfterNotice(resting, noticed("0000001", "cancelled", 0)))).toEqual([]);
});

test("잔고 알림은 현금과 신용을 분리해 패치하고 대출일이 실린 기존 신용 종목은 덮지 않는다", () => {
  const balance: TradingBalance = {
    accountRef: "a",
    holdings: [{ code: "005930", name: "삼성전자", quantity: 3, sellableQuantity: 3, averagePrice: 69_000, currentPrice: 70_000, evaluationProfit: 3_000, profitRateCenti: 145 }],
    creditHoldings: [{ code: "005930", name: "삼성전자", quantity: 20, sellableQuantity: 20, averagePrice: 68_000, currentPrice: 70_000, evaluationProfit: 40_000, profitRateCenti: 294 }],
    totalPurchase: 207_000,
    totalEvaluation: 210_000,
    totalProfit: 3_000,
    estimatedAsset: null,
  };
  const bought = balanceAfterNotice(balance, { symbol: "005930", quantity: 5, sellableQuantity: 4, averagePrice: 69_400, credit: false });
  expect(bought.holdings[0]).toMatchObject({ name: "삼성전자", quantity: 5, sellableQuantity: 4, averagePrice: 69_400, evaluationProfit: 3_000 });
  expect(bought.creditHoldings[0]?.quantity).toBe(20);
  expect(bought.totalPurchase).toBe(207_000);
  expect(balanceAfterNotice(balance, { symbol: "005930", quantity: 0, sellableQuantity: 0, averagePrice: 0, credit: false }).holdings).toEqual([]);
  expect(balanceAfterNotice(balance, { symbol: "000660", quantity: 2, sellableQuantity: 2, averagePrice: 100, credit: false }).holdings.map((holding) => holding.code)).toEqual(["005930", "000660"]);

  const creditWhole = balanceAfterNotice(balance, { symbol: "005930", quantity: 15, sellableQuantity: 15, averagePrice: 68_500, credit: true });
  expect(creditWhole.holdings[0]?.quantity).toBe(3);
  expect(creditWhole.creditHoldings[0]).toMatchObject({ quantity: 15, sellableQuantity: 15, averagePrice: 68_500 });

  const creditLotExisting = balanceAfterNotice(balance, { symbol: "005930", quantity: 8, sellableQuantity: 8, averagePrice: 68_000, credit: true, loanDate: "20261201" });
  expect(creditLotExisting).toBe(balance);

  const creditLotNew = balanceAfterNotice(balance, { symbol: "000660", quantity: 4, sellableQuantity: 4, averagePrice: 200_000, credit: true, loanDate: "20261205" });
  expect(creditLotNew.holdings).toEqual(balance.holdings);
  expect(creditLotNew.creditHoldings.map((holding) => [holding.code, holding.quantity])).toEqual([["005930", 20], ["000660", 4]]);

  expect(openAfterNotice([], noticed("0000010", "accepted", 10, undefined, true))[0]?.credit).toBe(true);
});

test("체결가가 없는 알림은 주문가를 체결가처럼 보이지 않는다", () => {
  const fill = fillOf(noticed("0000001", "filled", 4))!;

  expect(fill).toEqual({ report: { orderNo: "0000001", code: "005930", side: "buy", price: 0, filledQuantity: 6, remaining: 4 }, cumulativeQuantity: 6 });
  expect(statusOfFill(fill.report).text).toBe("체결 · 매수 6 · 남음 4");
  expect(fillOf({ ...noticed("0000001", "filled", 4), fillPrice: 69_900 }, 2)).toMatchObject({ report: { price: 69_900, filledQuantity: 2 }, cumulativeQuantity: 6 });
});

test("상세가 없는 알림은 상세로 읽지 않는다", () => {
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

const openKey = ["open"];
const keys = { open: openKey, balance: ["balance"] };
const listedAfter = (client: QueryClient) => (client.getQueryData<TradingOpenOrders>(openKey)?.orders ?? []).map((order) => [order.orderNo, order.openQuantity]);
const clientListing = (orders: readonly TradingOpenOrder[] = []) => {
  const client = new QueryClient();
  client.setQueryData<TradingOpenOrders>(openKey, { accountRef: "a", orders: [...orders] });
  return client;
};

test("순서가 뒤바뀌거나 다시 온 체결 알림이 끝난 주문을 미체결로 되살리지 않는다", () => {
  const client = clientListing();
  const notices = noticesOf(client);

  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 5) }, keys);
  expect(listedAfter(client)).toEqual([["0000001", 5]]);
  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 0) }, keys);
  expect(listedAfter(client)).toEqual([]);
  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 5) }, keys);

  expect(listedAfter(client)).toEqual([]);
});

test("끝난 주문의 접수 알림이 다시 와도 미체결로 되살리지 않는다", () => {
  const client = clientListing();
  const notices = noticesOf(client);

  notices.hear("a", { kind: "order", order: noticed("0000001", "accepted", 10) }, keys);
  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 0) }, keys);
  notices.hear("a", { kind: "order", order: noticed("0000001", "accepted", 10) }, keys);

  expect(listedAfter(client)).toEqual([]);
});

test("이미 본 잔량보다 늘어난 알림은 무시하고 같은 알림이 두 번 와도 같다", () => {
  const client = clientListing();
  const notices = noticesOf(client);

  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 4) }, keys);
  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 7) }, keys);
  expect(listedAfter(client)).toEqual([["0000001", 4]]);
  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 4) }, keys);
  expect(listedAfter(client)).toEqual([["0000001", 4]]);
  notices.hear("a", { kind: "order", order: noticed("0000001", "filled", 2) }, keys);
  expect(listedAfter(client)).toEqual([["0000001", 2]]);
});

test("조회가 이미 아는 잔량보다 늘어난 알림은 그 행을 되돌리지 않는다", () => {
  const resting = [{ ...openOrder("0000001", "buy", 70_100, 10), openQuantity: 3 }];

  expect(rows(openAfterNotice(resting, noticed("0000001", "filled", 5)))).toEqual([["0000001", 70_100, 3]]);
  expect(rows(openAfterNotice(resting, noticed("0000001", "filled", 2)))).toEqual([["0000001", 70_100, 2]]);
});

test("알림으로 만든 정정 행은 원주문 행의 이름·시장·주문 시각을 이어받고 원주문번호를 적는다", () => {
  const resting = [{ ...openOrder("0000001", "buy", 70_000, 10), venue: "nxt" as const, orderedAt: "093000" }];

  const [amended] = openAfterNotice(resting, noticed("0000002", "amended", 10, "0000001"));

  expect(amended).toMatchObject({ orderNo: "0000002", name: "삼성전자", venue: "nxt", orderedAt: "093000", originalOrderNo: "0000001", price: 70_100 });
});

test("원주문이 목록에 없으면 같은 종목 행의 이름을 쓰고 모르는 값은 기본으로 둔다", () => {
  const other = [openOrder("0000005", "sell", 71_000, 3)];

  expect(openAfterNotice(other, noticed("0000002", "accepted", 10))[1]).toMatchObject({ name: "삼성전자", venue: "krx", orderedAt: "", originalOrderNo: null });
  expect(openAfterNotice([], noticed("0000002", "accepted", 10))[0]).toMatchObject({ name: "005930" });
});

test("엔진이 모르는 새 상태의 알림은 목록을 바꾸지 않는다", () => {
  const resting = [openOrder("0000001", "buy", 70_000, 10)];

  expect(openAfterNotice(resting, noticed("0000002", "future_state" as AccountUpdateOrderState, 10))).toEqual(resting);
});

test("체결 알림 천 건은 기억 시간이 지나면 모두 잊힌다", () => {
  vi.useFakeTimers();
  const client = clientListing();
  const notices = noticesOf(client);
  for (let order = 1; order <= 1000; order += 1) {
    const orderNo = String(order).padStart(7, "0");
    notices.hear("a", { kind: "order", order: { ...noticed(orderNo, "filled", 0), fillNo: orderNo, fillPrice: 70_000 } }, keys);
  }
  expect(notices.retainedCounts()).toMatchObject({ finished: 1000, fills: 1000, fillNos: 1000, remaining: 1000 });

  vi.advanceTimersByTime(PENDING_MEMORY_MS * 3);

  expect(notices.retainedCounts()).toEqual({ heard: 0, finished: 0, fills: 0, fillNos: 0, remaining: 0, patches: 0 });
});

test("조회가 실패해도 패치는 쌓이지 않고, 조회가 도는 동안만 두었다가 끝나면 비운다", async () => {
  const client = clientListing();
  const notices = noticesOf(client);
  for (let order = 1; order <= 50; order += 1) notices.hear("a", { kind: "order", order: noticed(String(order).padStart(7, "0"), "accepted", 10) }, keys);
  expect(notices.retainedCounts().patches).toBe(0);

  let fail: (error: Error) => void = () => undefined;
  const failing = notices.openAfter("a", () => new Promise<TradingOpenOrders>((_resolve, reject) => { fail = reject; }));
  for (let order = 51; order <= 100; order += 1) notices.hear("a", { kind: "order", order: noticed(String(order).padStart(7, "0"), "accepted", 10) }, keys);
  expect(notices.retainedCounts().patches).toBe(50);
  fail(new Error("조회 실패"));
  await expect(failing).rejects.toThrow("조회 실패");

  expect(notices.retainedCounts().patches).toBe(0);
  const later = await notices.openAfter("a", async () => ({ accountRef: "a", orders: [] }));
  expect(later.orders).toEqual([]);
});

test("조회가 도는 동안 온 패치는 그 조회 답에 적용하고 나중에 시작한 조회에는 다시 적용하지 않는다", async () => {
  const client = clientListing();
  const notices = noticesOf(client);
  let answer: (data: TradingOpenOrders) => void = () => undefined;
  const reading = notices.openAfter("a", () => new Promise<TradingOpenOrders>((resolve) => { answer = resolve; }));

  notices.hear("a", { kind: "order", order: noticed("0000001", "accepted", 10) }, keys);
  answer({ accountRef: "a", orders: [] });

  expect((await reading).orders.map((order) => order.orderNo)).toEqual(["0000001"]);
  expect((await notices.openAfter("a", async () => ({ accountRef: "a", orders: [] }))).orders).toEqual([]);
});

test("체결 통지가 온 스톱은 발동한 것이라 도달 가격을 지우고, 다른 통지는 남긴다", () => {
  const waiting = [{ ...openOrder("0000001", "buy", 70_100, 10), stopPrice: 70_000 }];
  expect(openAfterNotice(waiting, noticed("0000001", "filled", 4))[0]).not.toHaveProperty("stopPrice");
  expect(openAfterNotice(waiting, noticed("0000001", "accepted", 6))[0]).toMatchObject({ openQuantity: 6, stopPrice: 70_000 });
});
