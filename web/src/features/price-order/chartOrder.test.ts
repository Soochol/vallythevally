import { describe, expect, it } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { BROKERS } from "../../lib/brokers";
import { groupWithPending, splitOpenOrders } from "../order/orderRules";
import { stopLimitGate } from "../order/priceReach";
import { chartOrderLines, draftQuantity, isChartOrder, openDraft, sideView, type SideInput, startingQuantity } from "./chartOrder";

const at = (usedAt: number, quantity: number) => ({ quantity, usedAt });

describe("startingQuantity", () => {
  const entries = { "l|order|005930": at(10, 30), "l|cell-0|005930": at(20, 40), "l|cell-0|000660": at(30, 50) };

  it("takes the latest quantity of that symbol from any window", () => {
    expect(startingQuantity(entries, "005930", true)).toBe(40);
    expect(startingQuantity(entries, "035420", true)).toBe(10);
  });

  it("is 10 when the last entry is not kept", () => {
    expect(startingQuantity(entries, "005930", false)).toBe(10);
  });
});

describe("draftQuantity", () => {
  const draft = openDraft({ seq: 1, price: 70_000, anchor: { left: 0, right: 0, top: 0, bottom: 0 } }, 10);

  it("recalculates a quantity picked by amount when the price changes", () => {
    const picked = { ...draft, amountMan: 100 };
    expect(draftQuantity(picked)).toBe(14);
    expect(draftQuantity({ ...picked, price: 50_000 })).toBe(20);
  });

  it("keeps a typed quantity when the price changes", () => {
    expect(draftQuantity({ ...draft, price: 50_000 })).toBe(10);
  });
});

describe("sideView", () => {
  const open = stopLimitGate({ now: Date.UTC(2026, 10, 25, 1, 0) / 1000, closedToday: false, capabilities: BROKERS.kiwoom.trading });
  const input: Omit<SideInput, "side" | "price"> = {
    last: 190_000,
    krxLast: 190_000,
    slackTenths: 5,
    quantity: 10,
    buyRatio: null,
    rule: "stock",
    bounds: { lower: null, upper: null },
    gate: open,
    replayLocked: false,
    hasAccount: true,
    sessionBlock: null,
    check: { buying: null, sellable: 100, nxtNotTraded: false },
  };

  it("shows the order amount at the limit price and marks a stop with 까지", () => {
    expect(sideView({ ...input, side: "buy", price: 197_000 })).toMatchObject({ label: "오르면 매수", detail: "10주 · 1,980,000원까지", blocked: false });
    expect(sideView({ ...input, side: "sell", price: 197_000 })).toMatchObject({ label: "오르면 매도", detail: "10주 · 1,970,000원", blocked: false });
  });

  it("shows why a side is blocked", () => {
    expect(sideView({ ...input, side: "buy", price: 190_000 })).toMatchObject({ label: "매수", detail: "현재가와 같은 가격", blocked: true });
    expect(sideView({ ...input, side: "sell", price: 197_000, quantity: 101 })).toMatchObject({ detail: "매도가능 100주", blocked: true });
  });

  it("sizes a buy ratio at the limit price", () => {
    const buying = { funding: "cash", amount: 1_980_000, cashAmount: 1_980_000, marginAmount: null, creditEligible: true, creditUnavailableReason: null } as const;
    expect(sideView({ ...input, side: "buy", price: 197_000, buyRatio: 100, check: { ...input.check, buying } }).detail).toBe("10주 · 1,980,000원까지");
  });
});

const open = (orderNo: string, patch: Partial<TradingOpenOrder> = {}): TradingOpenOrder => ({
  orderNo,
  code: "005930",
  name: "삼성전자",
  status: "접수",
  originalOrderNo: null,
  side: "buy",
  price: 70_000,
  quantity: 10,
  openQuantity: 10,
  orderedAt: "10:00:00",
  venue: "krx",
  credit: false,
  ...patch,
});

describe("chartOrderLines", () => {
  const orders = [open("2", { price: 198_000, stopPrice: 197_000 }), open("1"), open("3", { side: "sell", price: 70_000, openQuantity: 3 })];
  const split = splitOpenOrders(orders, []);

  it("draws one line per price and side, a waiting stop at its trigger price", () => {
    const lines = chartOrderLines(groupWithPending(split.regular.orders, [], "005930"), groupWithPending(split.stop.orders, [], "005930"));
    expect(lines.map((line) => [line.id, line.group.price, line.label])).toEqual([
      ["1", 70_000, "내리면 매수 10주"],
      ["2", 197_000, "오르면 매수 10주"],
      ["3", 70_000, "오르면 매도 3주"],
    ]);
  });

  it("joins orders of the same side and price into one line", () => {
    const same = [open("5", { side: "sell", openQuantity: 41 }), open("4", { side: "sell", openQuantity: 41 }), open("6")];
    const lines = chartOrderLines(groupWithPending(same, [], "005930"));
    expect(lines.map((line) => [line.id, line.label])).toEqual([["4", "오르면 매도 82주 · 2건"], ["6", "내리면 매수 10주"]]);
  });

  it("leaves out after-hours orders and other symbols", () => {
    expect(isChartOrder(open("1"), "005930")).toBe(true);
    expect(isChartOrder(open("1", { afterHours: "post" }), "005930")).toBe(false);
    expect(isChartOrder(open("1", { code: "000660" }), "005930")).toBe(false);
  });
});
