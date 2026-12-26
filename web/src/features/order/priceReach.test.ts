import { describe, expect, it } from "vitest";
import { BROKERS } from "../../lib/brokers";
import {
  clampOrderDrag,
  labelShifts,
  reachBlock,
  reachOf,
  reachOrder,
  slackLimit,
  slackTenthsOf,
  stopLimitGate,
  type ReachBlockInput,
} from "./priceReach";

const NO_BOUNDS = { lower: null, upper: null };
const kiwoom = BROKERS.kiwoom.trading;
const kst = (hour: number, minute: number, second = 0) => Date.UTC(2026, 10, 25, hour - 9, minute, second) / 1000;
const gateAt = (now: number, closedToday = false, capabilities = kiwoom) => stopLimitGate({ now, closedToday, capabilities });

describe("reachOrder", () => {
  const base = { slackTenths: 5, rule: "stock", bounds: NO_BOUNDS } as const;

  it.each([
    ["buy", 197_000, "above", "오르면 매수", { kind: "stop_limit", trigger: 197_000, limit: 198_000 }],
    ["buy", 180_000, "below", "내리면 매수", { kind: "limit", price: 180_000 }],
    ["sell", 197_000, "above", "오르면 매도", { kind: "limit", price: 197_000 }],
    ["sell", 180_000, "below", "내리면 매도", { kind: "stop_limit", trigger: 180_000, limit: 179_100 }],
  ] as const)("%s at %i against a last price of 190,000", (side, price, reach, verb, order) => {
    expect(reachOrder({ ...base, side, price, last: 190_000 })).toEqual({ reach, verb, order });
  });

  it("has no order at the last price itself", () => {
    expect(reachOf(190_000, 190_000)).toBeNull();
    expect(reachOrder({ ...base, side: "buy", price: 190_000, last: 190_000 })).toBeNull();
  });
});

describe("slackLimit", () => {
  it.each([
    ["buy", 197_000, 198_000],
    ["buy", 200_500, 202_000],
    ["sell", 197_000, 196_000],
    ["sell", 200_500, 199_400],
  ] as const)("%s %i with 0.5%% slack is %i", (side, trigger, limit) => {
    expect(slackLimit(side, trigger, 5, "stock", NO_BOUNDS)).toBe(limit);
  });

  it("stays inside the daily price limits", () => {
    expect(slackLimit("buy", 130_000, 5, "stock", { lower: 70_000, upper: 130_200 })).toBe(130_200);
    expect(slackLimit("sell", 70_100, 5, "stock", { lower: 70_000, upper: 130_200 })).toBe(70_000);
  });

  it("moves the limit by one tick per 0.1% from 0 to 3%", () => {
    for (let tenths = 0; tenths <= 30; tenths++) {
      expect(slackLimit("buy", 100_000, tenths, "stock", NO_BOUNDS)).toBe(100_000 + 100 * tenths);
      expect(slackLimit("sell", 100_000, tenths, "stock", NO_BOUNDS)).toBe(100_000 - 100 * tenths);
    }
  });
});

describe("slackTenthsOf", () => {
  it("restores a slack that reproduces the stored limit", () => {
    for (let tenths = 0; tenths <= 30; tenths++) {
      expect(slackTenthsOf("buy", 100_000, 100_000 + 100 * tenths, "stock", NO_BOUNDS)).toBe(tenths);
      expect(slackTenthsOf("sell", 100_000, 100_000 - 100 * tenths, "stock", NO_BOUNDS)).toBe(tenths);
    }
  });

  it("prefers 0.5% when several slacks give the same limit", () => {
    expect(slackTenthsOf("buy", 197_000, 198_000, "stock", NO_BOUNDS)).toBe(5);
    expect(slackTenthsOf("buy", 5_000, 5_030, "stock", NO_BOUNDS)).toBe(5);
  });

  it.each([
    ["buy", 100_000, 105_000, 101_000, 106_100],
    ["sell", 90_000, 80_000, 89_000, 79_100],
    ["buy", 100_000, 99_000, 101_000, 100_000],
    ["sell", 90_000, 91_000, 89_000, 89_900],
  ] as const)("keeps the own ratio of a %s stop %i/%i outside 0 to 3%% when it moves to %i", (side, trigger, limit, to, moved) => {
    expect(slackLimit(side, to, slackTenthsOf(side, trigger, limit, "stock", NO_BOUNDS), "stock", NO_BOUNDS)).toBe(moved);
  });

  it("gives back the stored limit for an own ratio at the same stop price", () => {
    for (const [side, trigger, limit] of [["buy", 70_000, 73_500], ["sell", 70_000, 66_500], ["buy", 90_000, 100_000], ["sell", 30_000, 27_350]] as const) {
      expect(slackLimit(side, trigger, slackTenthsOf(side, trigger, limit, "stock", NO_BOUNDS), "stock", NO_BOUNDS)).toBe(limit);
    }
  });

  it("still stays inside the daily price limits with an own ratio", () => {
    const bounds = { lower: 70_000, upper: 130_000 };
    expect(slackLimit("buy", 125_000, slackTenthsOf("buy", 100_000, 110_000, "stock", bounds), "stock", bounds)).toBe(130_000);
    expect(slackLimit("sell", 75_000, slackTenthsOf("sell", 90_000, 80_000, "stock", bounds), "stock", bounds)).toBe(70_000);
  });
});

describe("stopLimitGate", () => {
  it.each([
    [kst(8, 29, 59), "closed"],
    [kst(8, 30), "open"],
    [kst(15, 29, 59), "open"],
    [kst(15, 30), "closed"],
  ] as const)("at %i is %s", (now, kind) => {
    expect(gateAt(now).kind).toBe(kind);
  });

  it("names the window when it is closed, on a closed day too", () => {
    const closed = { kind: "closed", reason: "hours", title: "08:30~15:30에 가능" };
    expect(gateAt(kst(15, 30))).toEqual(closed);
    expect(gateAt(kst(10, 0), true)).toEqual(closed);
  });

  it("follows shifted trading hours", () => {
    const hours = { openMinute: 10 * 60, closeMinute: 16 * 60 + 30 };
    expect(stopLimitGate({ now: kst(9, 0), closedToday: false, capabilities: kiwoom, hours })).toMatchObject({ title: "09:30~16:30에 가능" });
    expect(stopLimitGate({ now: kst(16, 0), closedToday: false, capabilities: kiwoom, hours }).kind).toBe("open");
  });

  it("is unsupported outside Kiwoom", () => {
    expect(gateAt(kst(10, 0), false, BROKERS.toss.trading)).toMatchObject({ kind: "closed", reason: "unsupported" });
    expect(gateAt(kst(10, 0), false, BROKERS.kis.trading)).toMatchObject({ kind: "closed", reason: "unsupported" });
  });
});

describe("reachBlock", () => {
  const buying = { funding: "cash", amount: 10_000_000, marginAmount: null, cashAmount: 10_000_000, creditEligible: true, creditUnavailableReason: null } as const;
  const input = (overrides: Partial<ReachBlockInput> = {}): ReachBlockInput => ({
    side: "buy",
    price: 197_000,
    last: 190_000,
    krxLast: 190_000,
    slackTenths: 5,
    quantity: 10,
    rule: "stock",
    bounds: { lower: 133_000, upper: 247_000 },
    gate: gateAt(kst(10, 0)),
    replayLocked: false,
    hasAccount: true,
    sessionBlock: null,
    check: { buying, sellable: 40, nxtNotTraded: false },
    ...overrides,
  });

  it("lets both a waiting and a resting order through", () => {
    expect(reachBlock(input())).toBeNull();
    expect(reachBlock(input({ price: 180_000 }))).toBeNull();
    expect(reachBlock(input({ side: "sell" }))).toBeNull();
    expect(reachBlock(input({ side: "sell", price: 180_000 }))).toBeNull();
  });

  it.each([
    ["no last price", { last: null }, "현재가를 아직 받지 못했습니다"],
    ["the last price", { price: 190_000 }, "현재가와 같은 가격"],
    ["replay", { replayLocked: true }, "호가 복기를 해제해야 주문이 들어갑니다"],
    ["no account", { hasAccount: false }, "주문 계좌 없음"],
    ["a session block", { sessionBlock: "주문 연결을 확인하고 있습니다" }, "주문 연결을 확인하고 있습니다"],
    ["a price past the limits", { price: 250_000 }, "상·하한가를 벗어난 가격"],
    ["an off-tick price", { price: 197_050 }, "호가 단위에 맞지 않는 가격"],
    ["no quantity", { quantity: 0 }, "수량을 입력하세요"],
    ["more than the holding", { side: "sell", quantity: 41 }, "매도가능 40주"],
    ["more than the buying power", { quantity: 51 }, "주문가능 금액 초과"],
    ["more than the credit limit", { quantity: 51, check: { buying: { ...buying, funding: "credit" }, sellable: 40, nxtNotTraded: false } }, "신용 한도 초과"],
  ] as const)("blocks %s", (_, overrides, reason) => {
    expect(reachBlock(input(overrides))).toBe(reason);
  });

  it("counts the buying power against the limit price, not the price to reach", () => {
    const power = (amount: number) => ({ buying: { ...buying, amount }, sellable: 40, nxtNotTraded: false });
    expect(reachBlock(input({ check: power(1_979_999) }))).toBe("주문가능 금액 초과");
    expect(reachBlock(input({ check: power(1_980_000) }))).toBeNull();
  });

  it("closes only the waiting side outside the stop window", () => {
    const gate = gateAt(kst(15, 30));
    expect(reachBlock(input({ gate }))).toBe("08:30~15:30에 가능");
    expect(reachBlock(input({ gate, price: 180_000 }))).toBeNull();
    expect(reachBlock(input({ gate, side: "sell", price: 180_000 }))).toBe("08:30~15:30에 가능");
    expect(reachBlock(input({ gate, side: "sell" }))).toBeNull();
  });

  it("keeps the resting order usable without Kiwoom", () => {
    const gate = gateAt(kst(10, 0), false, BROKERS.toss.trading);
    expect(reachBlock(input({ gate }))).toBe("지원하지 않는 계좌");
    expect(reachBlock(input({ gate, price: 180_000 }))).toBeNull();
  });

  it("waits on the previous close one second after the open while KRX has not traded", () => {
    const gate = gateAt(kst(9, 0, 1));
    expect(reachBlock(input({ gate, price: 67_000, last: 65_000, krxLast: 70_000, bounds: NO_BOUNDS }))).toBe("KRX 기준 이미 도달");
  });

  it("blocks a waiting order when the chosen price lies between the venues", () => {
    const gate = gateAt(kst(10, 0));
    expect(reachBlock(input({ gate, price: 70_100, last: 69_900, krxLast: 70_200, bounds: NO_BOUNDS }))).toBe("KRX 기준 이미 도달");
    expect(reachBlock(input({ gate, price: 70_100, last: 69_900, krxLast: 70_100, bounds: NO_BOUNDS }))).toBe("KRX 기준 이미 도달");
    expect(reachBlock(input({ gate, side: "sell", price: 69_800, last: 69_900, krxLast: 69_700, bounds: NO_BOUNDS }))).toBe("KRX 기준 이미 도달");
    expect(reachBlock(input({ gate, price: 70_100, last: 69_900, krxLast: 70_000, bounds: NO_BOUNDS }))).toBeNull();
  });

  it("holds a waiting order until the KRX price is known and leaves a resting one alone", () => {
    expect(reachBlock(input({ krxLast: null }))).toBe("KRX 가격 확인 중");
    expect(reachBlock(input({ krxLast: null, price: 180_000 }))).toBeNull();
  });

  it("lets an NXT-untraded symbol wait on KRX but not rest on NXT", () => {
    const check = { buying, sellable: 40, nxtNotTraded: true };
    expect(reachBlock(input({ check }))).toBeNull();
    expect(reachBlock(input({ check, price: 180_000 }))).toBe("NXT 미거래 종목");
  });
});

describe("clampOrderDrag", () => {
  it.each([
    ["limit", "buy", 105_000, 99_900],
    ["limit", "sell", 95_000, 100_100],
    ["stop_limit", "buy", 95_000, 100_100],
    ["stop_limit", "sell", 105_000, 99_900],
  ] as const)("keeps a %s %s one tick off the last price", (kind, side, price, clamped) => {
    expect(clampOrderDrag(kind, side, price, 100_000, "stock")).toBe(clamped);
  });

  it("leaves a price on the right side alone", () => {
    expect(clampOrderDrag("limit", "buy", 90_000, 100_000, "stock")).toBe(90_000);
    expect(clampOrderDrag("stop_limit", "buy", 110_000, 100_000, "stock")).toBe(110_000);
  });
});

describe("labelShifts", () => {
  it("pushes a label left of the ones within 26px of it", () => {
    expect(labelShifts([{ y: 100, width: 60 }, { y: 110, width: 50 }, { y: 200, width: 40 }, { y: 112, width: 30 }])).toEqual([20, 86, 20, 142]);
  });
});
