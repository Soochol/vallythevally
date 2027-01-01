import { expect, test } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { ownOrdersOf } from "./useOwnOrders";

const CODE = "005930";
const order = (orderNo: string, side: "buy" | "sell", price: number, openQuantity: number, patch: Partial<TradingOpenOrder> = {}): TradingOpenOrder => ({
  orderNo, code: CODE, name: "삼성전자", side, quantity: openQuantity, price, openQuantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx", credit: false, ...patch,
});

test("내 주문은 같은 종목의 남은 지정가 수량을 방향과 가격마다 더한다", () => {
  const own = ownOrdersOf([order("1", "buy", 70_000, 5), order("2", "buy", 70_000, 7), order("3", "sell", 71_000, 3)], CODE);
  expect([...own!.buy]).toEqual([[70_000, 12]]);
  expect([...own!.sell]).toEqual([[71_000, 3]]);
});

test("다른 종목과 시간외·시그널 주문, 남은 수량이 없는 주문은 빼고 남는 것이 없으면 null이다", () => {
  expect(ownOrdersOf([order("1", "sell", 0, 3, { afterHours: "post" }), order("2", "buy", 70_100, 1, { stopPrice: 70_000 }), order("3", "buy", 70_000, 0)], CODE)).toBeNull();
  expect(ownOrdersOf([order("1", "buy", 70_000, 5)], "000660")).toBeNull();
});
