import { expect, test } from "vitest";
import type { TradingCreditOrderable } from "../../api/generated/TradingCreditOrderable";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import type { PendingWrite } from "./pendingWrites";
import { cashMarginLimit } from "../../orders/order/funds";
import { type BuyingPower, buyingPowerOf, buyQuantityForRatio, buyRatioLabel, deductBuyingPower, deductOrderable, type DragSource, modifyBuyProblem, type DragTarget, dragQuantity, dragSide, groupOpenOrders, groupWithPending, HIGH_VALUE_WON, isAmendableOrder, splitAfterHours, judgeDrag, needsHighValueConfirm, openOrderPriceText, orderCountOf, orderQuantityForPrice, orderSideLabel, planCancel, type PriceGroup, quantityForAmount, quantityForRatio, RATIO_PRESETS, resolveQuantityDisplay, sideTotal, typedQuantity } from "./orderRules";

const order = (orderNo: string, side: "buy" | "sell", price: number, openQuantity: number, code = "005930", credit = false): TradingOpenOrder => ({
  orderNo, code, name: "삼성전자", side, quantity: openQuantity, price, openQuantity, status: "접수", orderedAt: "090000", originalOrderNo: null, venue: "krx", credit,
});

test("같은 방향·가격의 미체결 잔량은 한 칩으로 합친다", () => {
  const groups = groupOpenOrders([order("0000003", "buy", 71_000, 5), order("0000001", "buy", 71_000, 7), order("0000002", "sell", 71_000, 4), order("0000004", "buy", 70_900, 1), order("0000005", "buy", 71_000, 9, "000660"), order("0000006", "buy", 71_000, 0)], "005930");
  expect(groups.get("buy:71000")?.quantity).toBe(12);
  expect(groups.get("buy:71000")?.orders.map((o) => o.orderNo)).toEqual(["0000001", "0000003"]);
  expect(groups.get("sell:71000")?.quantity).toBe(4);
  expect([...groups.keys()].sort()).toEqual(["buy:70900", "buy:71000", "sell:71000"]);
  expect(sideTotal(groups, "buy")).toEqual({ quantity: 13, count: 3 });
  expect(sideTotal(groups, "sell")).toEqual({ quantity: 4, count: 1 });
});

const chipGroup = (side: "buy" | "sell", price: number, quantities: number[]): PriceGroup => {
  const orders = quantities.map((quantity, index) => order(`000000${index + 1}`, side, price, quantity));
  return { side, price, quantity: quantities.reduce((sum, quantity) => sum + quantity, 0), orders };
};
const chip = (price = 71_000, side: "buy" | "sell" = "buy"): DragSource => ({ kind: "chip", group: chipGroup(side, price, [5, 7]) });
const listed: DragSource = { kind: "order", order: order("0000002", "buy", 71_000, 7) };
const total: DragSource = { kind: "total", side: "buy", groups: [chipGroup("buy", 71_000, [5, 7]), chipGroup("buy", 70_900, [3])] };
const cell = (side: "buy" | "sell", price: number): DragTarget => ({ kind: "cell", side, price });
const judge = (source: DragSource, target: DragTarget, escaped = false, canModify = true) => judgeDrag({ source, target, escaped, canModify });

test("칩: 사다리 밖이면 그 가격 취소, 같은 방향 다른 가격 칸이면 정정", () => {
  expect(judge(chip(), { kind: "outside" })).toEqual({ kind: "cancel" });
  expect(judge(chip(71_000, "sell"), { kind: "outside" })).toEqual({ kind: "cancel" });
  expect(judge(chip(), cell("buy", 71_100))).toEqual({ kind: "modify", price: 71_100 });
});

test("칩: 반대 방향 칸, 같은 칸, 사다리 안 빈 곳, Esc는 중단", () => {
  expect(judge(chip(), cell("sell", 71_100))).toEqual({ kind: "abort" });
  expect(judge(chip(), cell("buy", 71_000))).toEqual({ kind: "abort" });
  expect(judge(chip(), { kind: "ladder" })).toEqual({ kind: "abort" });
  expect(judge(chip(), { kind: "outside" }, true)).toEqual({ kind: "abort" });
  expect(judge(chip(), cell("buy", 71_100), true)).toEqual({ kind: "abort" });
});

test("목록 항목: 사다리 밖이면 그 주문 취소, 같은 방향 다른 가격 칸이면 그 주문 정정, 목록 상자 위는 중단", () => {
  expect(judge(listed, { kind: "outside" })).toEqual({ kind: "cancel" });
  expect(judge(listed, cell("buy", 70_900))).toEqual({ kind: "modify", price: 70_900 });
  expect(judge(listed, cell("sell", 70_900))).toEqual({ kind: "abort" });
  expect(judge(listed, cell("buy", 71_000))).toEqual({ kind: "abort" });
  expect(judge(listed, { kind: "origin" })).toEqual({ kind: "abort" });
  expect(judge(listed, { kind: "outside" }, true)).toEqual({ kind: "abort" });
});

test("합계 칸: 사다리 밖이면 그 방향 전부 취소, 같은 방향 칸이면 전체 정정, 합계 줄과 반대 방향 칸은 중단", () => {
  expect(judge(total, { kind: "outside" })).toEqual({ kind: "cancel" });
  expect(judge(total, { kind: "origin" })).toEqual({ kind: "abort" });
  expect(judge(total, cell("buy", 70_900))).toEqual({ kind: "modify", price: 70_900 });
  expect(judge({ kind: "total", side: "buy", groups: [chipGroup("buy", 70_900, [3])] }, cell("buy", 70_900))).toEqual({ kind: "abort" });
  expect(judge(total, cell("sell", 70_900))).toEqual({ kind: "abort" });
  expect(judge(total, { kind: "ladder" })).toEqual({ kind: "abort" });
  expect(judge(total, { kind: "outside" }, true)).toEqual({ kind: "abort" });
  for (const source of [chip(), listed, total]) {
    expect(judge(source, cell("buy", 70_900), false, false)).toEqual({ kind: "unsupported" });
    expect(judge(source, cell("sell", 70_900), false, false)).toEqual({ kind: "abort" });
    expect(judge(source, { kind: "ladder" }, false, false)).toEqual({ kind: "abort" });
    expect(judge(source, { kind: "outside" }, false, false)).toEqual({ kind: "cancel" });
  }
  expect(judge(chip(), cell("buy", 71_000), false, false)).toEqual({ kind: "abort" });
  expect(judge({ kind: "total", side: "buy", groups: [chipGroup("buy", 70_900, [3])] }, cell("buy", 70_900), false, false)).toEqual({ kind: "abort" });
});

test("고스트 수량은 끄는 대상의 잔량이다", () => {
  expect(dragQuantity(chip())).toBe(12);
  expect(dragQuantity(listed)).toBe(7);
  expect(dragQuantity(total)).toBe(15);
  expect(dragSide(listed)).toBe("buy");
  expect(dragSide(total)).toBe("buy");
});

test("1억원 경계에서 확인이 필요하다", () => {
  expect(HIGH_VALUE_WON).toBe(100_000_000);
  expect(needsHighValueConfirm(100_000, 999)).toBe(false);
  expect(needsHighValueConfirm(100_000, 1_000)).toBe(true);
  expect(needsHighValueConfirm(100_000, 1_001)).toBe(true);
  expect(needsHighValueConfirm(99_999, 1_000)).toBe(false);
});

test("금액은 가격으로 나눈 몫을 수량으로 쓰고 가격이 없으면 수량을 내지 않는다", () => {
  expect(quantityForAmount(1_000_000, 71_000)).toBe(14);
  expect(quantityForAmount(500, 71_000)).toBe(0);
  expect(quantityForAmount(1_000_000, 0)).toBeNull();
  expect(quantityForAmount(1_000_000, null)).toBeNull();
});

test("비율은 기준 수량의 25·50·75% 내림과 전량을 내고 기준 수량이 없으면 0이다", () => {
  expect(RATIO_PRESETS.map((preset) => preset.label)).toEqual(["25%", "50%", "75%", "전량"]);
  expect(RATIO_PRESETS.map((preset) => quantityForRatio(70, preset.percent))).toEqual([17, 35, 52, 70]);
  expect(RATIO_PRESETS.map((preset) => quantityForRatio(3, preset.percent))).toEqual([0, 1, 2, 3]);
  expect(quantityForRatio(0, 100)).toBe(0);
  expect(quantityForRatio(-5, 50)).toBe(0);
  expect(quantityForRatio(10, 0)).toBe(0);
});

test("주문 수량은 칸의 수 그대로다", () => {
  expect(typedQuantity("14")).toBe(14);
  expect(typedQuantity("12.9")).toBe(12);
  expect(typedQuantity("")).toBe(0);
  expect(typedQuantity("0")).toBe(0);
  expect(typedQuantity("abc")).toBe(0);
});

const cashPower = (amount: number, cashAmount = amount, marginAmount: number | null = null): BuyingPower => ({
  funding: "cash",
  amount,
  marginAmount,
  cashAmount,
  creditEligible: true,
  creditUnavailableReason: null,
});

const cashNoMargin = cashPower(1_000_000);

test("매수 비율 수량은 비율 예산을 가격으로 나눠 이중 내림 없이 계산하고 라벨을 제공한다", () => {
  expect(RATIO_PRESETS.map((preset) => buyRatioLabel(preset.percent))).toEqual(["25%", "50%", "75%", "전량"]);
  expect(buyQuantityForRatio(70_000, 10_000_000, 75)).toBe(107);
  expect(buyQuantityForRatio(70_000, 10_000_000, 50)).toBe(71);
  expect(buyQuantityForRatio(70_000, 10_000_000, 25)).toBe(35);
  expect(buyQuantityForRatio(70_000, 10_000_000, 100)).toBe(142);
  expect(buyQuantityForRatio(0, 10_000_000, 50)).toBe(0);
  expect(buyQuantityForRatio(70_000, 0, 50)).toBe(0);
  expect(buyQuantityForRatio(70_000, 10_000_000, 0)).toBe(0);
});

test("매수 비율 활성 상태에서는 클릭한 가격 기준으로 한도 금액 수량을 계산하고 매도나 일반 상태는 입력 수량을 그대로 쓴다", () => {
  const power = cashPower(10_000_000);
  expect(orderQuantityForPrice("buy", 70_000, 15, power, 25)).toBe(35);
  expect(orderQuantityForPrice("buy", 70_000, 15, power, 50)).toBe(71);
  expect(orderQuantityForPrice("buy", 70_000, 15, power, 75)).toBe(107);
  expect(orderQuantityForPrice("buy", 70_000, 15, power, 100)).toBe(142);
  expect(orderQuantityForPrice("buy", 70_100, 15, power, 100)).toBe(142);
  expect(orderQuantityForPrice("buy", 69_000, 15, power, 100)).toBe(144);
  expect(orderQuantityForPrice("buy", 70_100, 15, power, null)).toBe(15);
  expect(orderQuantityForPrice("sell", 70_100, 15, power, 100)).toBe(15);
  expect(orderQuantityForPrice("sell", 70_100, 15, power, 50)).toBe(15);
  expect(orderQuantityForPrice("buy", 70_100, 15, null, 100)).toBe(15);
});

test("비율 매수 기준은 주문 구분이 정한다. 현금은 119주(미수 없음), 현금+미수는 298주(미수 포함)로 계산하고 현금에서 직접 입력한 200주는 막고 현금+미수로 바꾸기를 권한다", () => {
  const sampleOrderable: TradingOrderable = {
    accountRef: "kiwoom:12345678",
    code: "005930",
    side: "buy",
    price: 72_000,
    amount: 21_495_000,
    quantity: 298,
    cashAmount: 8_596_000,
    cashQuantity: 119,
    marginAmount: 21_495_000,
    marginQuantity: 298,
    deposit: 8_596_000,
    unpaid: 0,
    stockRate: 40,
    accountRate: 40,
    appliedRate: 40,
  };
  const cash = buyingPowerOf("cash", sampleOrderable, { kind: "loading" })!;
  const cashMargin = buyingPowerOf("cash_margin", sampleOrderable, { kind: "loading" })!;
  expect(cash).toMatchObject({ funding: "cash", amount: 8_596_000, marginAmount: 21_495_000 });
  expect(cashMargin).toMatchObject({ funding: "cash_margin", amount: 21_495_000, marginAmount: 21_495_000 });
  expect(orderQuantityForPrice("buy", 72_000, 10, cash, 100)).toBe(119);
  expect(orderQuantityForPrice("buy", 72_000, 10, cashMargin, 100)).toBe(298);
  expect(resolveQuantityDisplay({ input: "10", buyRatio: 100, buying: cash, referencePrice: 72_000, hoveredPrice: null }).text).toBe("119");
  expect(resolveQuantityDisplay({ input: "10", buyRatio: 100, buying: cashMargin, referencePrice: 72_000, hoveredPrice: null }).text).toBe("298");
});

test("미수를 쓸 수 없으면 현금+미수 한도는 현금 한도와 같고 현금 한도 초과에 바꾸기를 권하지 않는다", () => {
  const blocked: TradingOrderable = {
    accountRef: "kiwoom:12345678",
    code: "005930",
    side: "buy",
    price: 72_000,
    amount: 8_596_000,
    quantity: 119,
    cashAmount: 8_596_000,
    cashQuantity: 119,
    marginAmount: 21_495_000,
    marginQuantity: 298,
    deposit: 8_596_000,
    unpaid: 0,
    stockRate: 40,
    accountRate: 100,
    appliedRate: 40,
  };
  const cash = buyingPowerOf("cash", blocked, { kind: "loading" })!;
  const cashMargin = buyingPowerOf("cash_margin", blocked, { kind: "loading" })!;
  expect(cash.marginAmount).toBeNull();
  expect(cashMargin).toMatchObject({ amount: 8_596_000, marginAmount: null });
});

test("수량 표시 해석은 고정 입력·현재가 기준 매수 비율·호버 호가 우선·0주·정보 부재 폴백을 구분해 반환한다", () => {
  const power = cashPower(7_000_000);
  expect(resolveQuantityDisplay({ input: "15", buyRatio: null, buying: power, referencePrice: 70_000, hoveredPrice: 70_100 })).toEqual({ kind: "fixed", text: "15" });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: power, referencePrice: 70_000, hoveredPrice: null })).toEqual({
    kind: "buyRatio",
    text: "50",
    source: "reference",
    price: 70_000,
    quantity: 50,
  });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: power, referencePrice: 70_000, hoveredPrice: 70_100 })).toEqual({
    kind: "buyRatio",
    text: "49",
    source: "hover",
    price: 70_100,
    quantity: 49,
  });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 100, buying: power, referencePrice: 70_000, hoveredPrice: 69_100 })).toEqual({
    kind: "buyRatio",
    text: "101",
    source: "hover",
    price: 69_100,
    quantity: 101,
  });
  const tight = cashPower(140_000);
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: tight, referencePrice: 70_000, hoveredPrice: 70_100 })).toEqual({
    kind: "buyRatio",
    text: "0",
    source: "hover",
    price: 70_100,
    quantity: 0,
  });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: power, referencePrice: 70_000, hoveredPrice: 0 })).toEqual({
    kind: "buyRatio",
    text: "50",
    source: "reference",
    price: 70_000,
    quantity: 50,
  });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: null, referencePrice: 70_000, hoveredPrice: 70_100 })).toEqual({ kind: "fixed", text: "15" });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: power, referencePrice: null, hoveredPrice: null })).toEqual({ kind: "fixed", text: "15" });
  expect(resolveQuantityDisplay({ input: "15", buyRatio: 50, buying: power, referencePrice: 0, hoveredPrice: null })).toEqual({ kind: "fixed", text: "15" });
});

test("매수 정정은 가격을 올려 늘어난 금액만 한도로 검사한다", () => {
  expect(modifyBuyProblem(70_000, 71_000, 400, cashNoMargin)).toBeNull();
  expect(modifyBuyProblem(70_000, 71_000, 1_001, cashNoMargin)).toBe("정정으로 늘어난 1,001,000원이 현금 한도 1,000,000원을 넘습니다");
  expect(modifyBuyProblem(71_000, 70_000, 1_000_000, cashNoMargin)).toBeNull();
  expect(modifyBuyProblem(70_000, 71_000, 1_000_000, null)).toBeNull();
});

test("주문 구분과 조회 응답에서 한도를 뽑고 신용·현금 방향 라벨을 만든다", () => {
  expect(buyingPowerOf("cash", null, { kind: "loading" })).toBeNull();
  expect(buyingPowerOf("credit", null, { kind: "loading" })).toBeNull();
  expect(buyingPowerOf("credit", null, { kind: "unavailable", cause: "query_failed", reason: "신용 약정 없음" })).toEqual({
    funding: "credit",
    amount: 0,
    marginAmount: null,
    cashAmount: 0,
    creditEligible: false,
    creditUnavailableReason: "신용 약정 없음",
  });
  const creditReady: TradingCreditOrderable = {
    accountRef: "a", code: "005930", price: 70_000, eligible: true, amount: 5_000_000, quantity: 71, depositRate: 45, reason: null,
  };
  expect(buyingPowerOf("credit", null, { kind: "ready", data: creditReady })).toEqual({
    funding: "credit",
    amount: 5_000_000,
    marginAmount: null,
    cashAmount: 0,
    creditEligible: true,
    creditUnavailableReason: null,
  });
  expect(orderSideLabel("buy")).toBe("매수");
  expect(orderSideLabel("sell")).toBe("매도");
  expect(orderSideLabel("buy", true)).toBe("신용 매수");
  expect(orderSideLabel("sell", true)).toBe("신용 매도");
});

const stamped = { code: "005930", since: 0 } as const;

test("접수한 신규 주문은 재조회에 없어도 칩에 더하고 재조회에 나타나면 재조회 값을 쓴다", () => {
  const placed = order("0000099", "buy", 70_000, 10);
  const writes: PendingWrite[] = [{ ...stamped, kind: "placed", order: placed }];
  const shown = groupWithPending([], writes, "005930").get("buy:70000");
  expect(shown?.quantity).toBe(10);
  expect(shown?.pending).toBeUndefined();
  const listed = order("0000099", "buy", 70_000, 4);
  const groups = groupWithPending([listed], writes, "005930");
  expect(groups.get("buy:70000")?.quantity).toBe(4);
  expect(groups.get("buy:70000")?.orders).toEqual([listed]);
});

test("접수한 취소의 주문은 재조회가 아직 돌려줘도 빼고 남은 수량이 0이면 칩을 지운다", () => {
  const gone = (orderNo: string): PendingWrite => ({ ...stamped, kind: "gone", orderNo });
  const orders = [order("0000001", "buy", 70_000, 5), order("0000002", "buy", 70_000, 7)];
  expect(groupWithPending(orders, [gone("0000001")], "005930").get("buy:70000")?.quantity).toBe(7);
  expect(groupWithPending(orders, [gone("0000001"), gone("0000002")], "005930").size).toBe(0);
});

test("보내는 중 표시는 빈 칸에 방향·수량의 칩을 그리고 합계에는 넣지 않는다", () => {
  const writes: PendingWrite[] = [{ ...stamped, kind: "sending", key: "k", side: "sell", price: 70_100, quantity: 3, listedWhenIn: 3 }];
  const groups = groupWithPending([], writes, "005930");
  expect(groups.get("sell:70100")).toEqual({ side: "sell", price: 70_100, quantity: 3, orders: [], pending: "sending" });
  expect(sideTotal(groups, "sell")).toEqual({ quantity: 0, count: 0 });
});

test("같은 빈 칸에 보내는 중 표시가 둘이면 칩 수량은 둘의 합이고 이미 걸린 가격의 칩은 그대로다", () => {
  const sending = (key: string, price: number, quantity: number): PendingWrite => ({ ...stamped, kind: "sending", key, side: "buy", price, quantity, listedWhenIn: 0 });
  const writes = [sending("a", 70_000, 10), sending("b", 70_000, 15), sending("c", 69_900, 4)];
  const groups = groupWithPending([order("0000001", "buy", 69_900, 5)], writes, "005930");
  expect(groups.get("buy:70000")).toMatchObject({ quantity: 25, pending: "sending" });
  expect(groups.get("buy:69900")?.quantity).toBe(5);
  expect(groups.get("buy:69900")?.pending).toBeUndefined();
});

test("취소 중·정정 중 표시는 대상 주문의 칩에 붙고 가격 단위 표시는 그 가격 칩 전체에 붙는다", () => {
  const orders = [order("0000001", "buy", 70_000, 5), order("0000002", "buy", 69_900, 7), order("0000003", "sell", 70_100, 2)];
  const writes: PendingWrite[] = [
    { ...stamped, kind: "canceling", key: "a", orderNo: "0000001" },
    { ...stamped, kind: "modifying", key: "b", orderNo: "0000002" },
    { ...stamped, kind: "canceling-price", key: "c", side: "sell", price: 70_100 },
  ];
  const groups = groupWithPending(orders, writes, "005930");
  expect(groups.get("buy:70000")?.pending).toBe("canceling");
  expect(groups.get("buy:69900")?.pending).toBe("modifying");
  expect(groups.get("sell:70100")?.pending).toBe("canceling");
});

test("다른 종목의 표시는 무시한다", () => {
  const writes: PendingWrite[] = [
    { code: "000660", since: 0, kind: "sending", key: "k", side: "buy", price: 70_000, quantity: 10, listedWhenIn: 0 },
    { code: "000660", since: 0, kind: "gone", orderNo: "0000001" },
    { code: "000660", since: 0, kind: "placed", order: { ...order("0000099", "buy", 70_000, 10), code: "000660" } },
  ];
  const groups = groupWithPending([order("0000001", "buy", 70_000, 5)], writes, "005930");
  expect([...groups.keys()]).toEqual(["buy:70000"]);
  expect(groups.get("buy:70000")?.quantity).toBe(5);
  expect(groups.get("buy:70000")?.pending).toBeUndefined();
});

test("접수한 신규를 곧바로 취소하면 재조회 전에도 그 칩에서 뺀다", () => {
  const placed = order("0000099", "buy", 70_000, 10);
  const writes: PendingWrite[] = [{ ...stamped, kind: "placed", order: placed }, { ...stamped, kind: "gone", orderNo: "0000099" }];
  expect(groupWithPending([], writes, "005930").size).toBe(0);
});

test("가격 묶음들의 주문 수를 센다", () => {
  const groups = [{ orders: [1, 2] }, { orders: [3] }];
  expect(orderCountOf(groups)).toBe(3);
  expect(orderCountOf([])).toBe(0);
});

test("여러 건 취소 대상은 지금 그 가격들에 걸린 주문과 보내는 중인 가격이고 건수에 보내는 중 주문을 더한다", () => {
  const sending = (price: number): PendingWrite => ({ ...stamped, kind: "sending", key: `s${price}`, side: "buy", price, quantity: 2, listedWhenIn: 0 });
  const groups = groupWithPending([order("0000001", "buy", 70_000, 5), order("0000002", "buy", 70_000, 7), order("0000003", "buy", 69_900, 3)], [sending(69_800)], "005930");
  const keys = [{ side: "buy", price: 70_000 }, { side: "buy", price: 69_900 }, { side: "buy", price: 69_800 }] as const;
  const plan = planCancel(groups, [sending(69_800)], "005930", keys);
  expect(plan).toMatchObject({ kind: "ready", orderCount: 4, sendingQuantity: 2 });
  expect(plan.kind === "ready" ? plan.targets.map((group) => group.price) : []).toEqual([70_000, 69_900, 69_800]);
  expect(planCancel(groups, [], "005930", [{ side: "sell", price: 70_000 }])).toEqual({ kind: "empty" });
});

test("걸린 주문과 보내는 중인 주문이 같은 가격에 있어도 취소를 계획한다", () => {
  const writes: PendingWrite[] = [{ ...stamped, kind: "sending", key: "s", side: "buy", price: 70_000, quantity: 1, listedWhenIn: 0 }];
  const groups = groupWithPending([order("0000001", "buy", 70_000, 5), order("0000003", "buy", 69_900, 3)], writes, "005930");
  expect(planCancel(groups, writes, "005930", [{ side: "buy", price: 70_000 }, { side: "buy", price: 69_900 }])).toMatchObject({ kind: "ready", orderCount: 3, sendingQuantity: 1 });
  expect(planCancel(groups, writes, "005930", [{ side: "buy", price: 69_900 }])).toMatchObject({ kind: "ready", orderCount: 1, sendingQuantity: 0 });
  expect(planCancel(groups, writes, "000660", [{ side: "buy", price: 70_000 }])).toMatchObject({ kind: "ready", sendingQuantity: 0 });
});

test("deductOrderable deducts cash while preserving margin availability semantics", () => {
  expect(deductOrderable(null, 1_000_000)).toBeNull();

  const kiwoomMargin: TradingOrderable = {
    accountRef: "kiwoom:12345678",
    code: "005930",
    side: "buy",
    price: 72_000,
    amount: 21_495_000,
    quantity: 298,
    cashAmount: 8_596_000,
    cashQuantity: 119,
    marginAmount: 21_495_000,
    marginQuantity: 298,
    deposit: 8_596_000,
    unpaid: 0,
    stockRate: 40,
    accountRate: 40,
    appliedRate: 40,
  };
  expect(deductOrderable(kiwoomMargin, 0)).toBe(kiwoomMargin);
  expect(deductOrderable(kiwoomMargin, -500)).toBe(kiwoomMargin);

  const afterBuy = deductOrderable(kiwoomMargin, 7_200_000)!;
  expect(afterBuy.cashAmount).toBe(1_396_000);
  expect(afterBuy.cashQuantity).toBe(19);
  expect(afterBuy.marginAmount).toBe(21_495_000);
  expect(afterBuy.marginQuantity).toBe(298);
  expect(afterBuy.amount).toBe(21_495_000);
  expect(afterBuy.quantity).toBe(298);
  expect(cashMarginLimit(afterBuy).marginAvailable).toBe(true);

  const kisNoMargin: TradingOrderable = {
    ...kiwoomMargin,
    accountRef: "kis:12345678",
    amount: 8_596_000,
    quantity: 119,
    marginAmount: 8_596_000,
    marginQuantity: 119,
    accountRate: null,
    appliedRate: null,
  };
  expect(cashMarginLimit(kisNoMargin).marginAvailable).toBe(false);
  const kisDeducted = deductOrderable(kisNoMargin, 7_200_000)!;
  expect(kisDeducted.cashAmount).toBe(1_396_000);
  expect(kisDeducted.cashQuantity).toBe(19);
  expect(kisDeducted.marginAmount).toBe(1_396_000);
  expect(kisDeducted.marginQuantity).toBe(19);
  expect(kisDeducted.amount).toBe(1_396_000);
  expect(kisDeducted.quantity).toBe(19);
  expect(cashMarginLimit(kisDeducted).marginAvailable).toBe(false);

  const nullMargin: TradingOrderable = {
    ...kiwoomMargin,
    amount: 8_596_000,
    quantity: 119,
    marginAmount: null,
    marginQuantity: null,
    accountRate: null,
    appliedRate: 100,
  };
  const nullMarginDeducted = deductOrderable(nullMargin, 9_000_000)!;
  expect(nullMarginDeducted.cashAmount).toBe(0);
  expect(nullMarginDeducted.cashQuantity).toBe(0);
  expect(nullMarginDeducted.marginAmount).toBeNull();
  expect(nullMarginDeducted.marginQuantity).toBeNull();
  expect(nullMarginDeducted.amount).toBe(0);
  expect(nullMarginDeducted.quantity).toBe(0);
});

test("deductBuyingPower deducts cash and cash_margin limits without touching credit", () => {
  expect(deductBuyingPower(null, 500_000)).toBeNull();
  const credit: BuyingPower = {
    funding: "credit",
    amount: 5_000_000,
    marginAmount: null,
    cashAmount: 0,
    creditEligible: true,
    creditUnavailableReason: null,
  };
  expect(deductBuyingPower(credit, 500_000)).toBe(credit);

  const cash = cashPower(8_596_000, 8_596_000, 21_495_000);
  expect(deductBuyingPower(cash, 0)).toBe(cash);
  expect(deductBuyingPower(cash, 7_200_000)).toEqual({
    ...cash,
    amount: 1_396_000,
    cashAmount: 1_396_000,
  });
  expect(deductBuyingPower(cash, 20_000_000)).toEqual({
    ...cash,
    amount: 0,
    cashAmount: 0,
  });

  const cashMargin: BuyingPower = { ...cash, funding: "cash_margin", amount: 21_495_000 };
  expect(deductBuyingPower(cashMargin, 7_200_000)).toEqual({
    ...cashMargin,
    amount: 21_495_000,
    cashAmount: 1_396_000,
  });

  const cashMarginLocked: BuyingPower = { ...cashNoMargin, funding: "cash_margin" };
  expect(deductBuyingPower(cashMarginLocked, 400_000)).toEqual({
    ...cashMarginLocked,
    amount: 600_000,
    cashAmount: 600_000,
  });
});

const afterHoursOrder = (orderNo: string, side: "buy" | "sell", quantity: number, afterHours: "pre" | "post" = "post"): TradingOpenOrder => ({ ...order(orderNo, side, 0, quantity), afterHours });

test("시간외 주문은 미체결과 접수 표시 모두에서 나머지와 가른다. 사다리 칩과 시계 합계는 나머지만, 시간외 합계는 시간외만 센다", () => {
  const writes: PendingWrite[] = [
    { kind: "sending", key: "send-1", code: "005930", since: 1, side: "sell", price: 0, quantity: 2, listedWhenIn: 0, afterHours: "post" },
    { kind: "sending", key: "send-2", code: "005930", since: 1, side: "buy", price: 71_000, quantity: 1, listedWhenIn: 0 },
    { kind: "placed", code: "005930", since: 1, order: afterHoursOrder("0000010", "buy", 4) },
    { kind: "canceling", key: "cancel-1", code: "005930", since: 1, orderNo: "0000003", afterHours: "pre" },
    { kind: "canceling", key: "cancel-2", code: "005930", since: 1, orderNo: "0000001" },
    { kind: "canceling-price", key: "cancel-3", code: "005930", since: 1, side: "buy", price: 71_000 },
  ];
  const split = splitAfterHours([order("0000001", "buy", 71_000, 5), afterHoursOrder("0000003", "sell", 3, "pre")], writes);
  expect(split.regular.orders.map((o) => o.orderNo)).toEqual(["0000001"]);
  expect(split.afterHours.orders.map((o) => o.orderNo)).toEqual(["0000003"]);
  expect(split.regular.writes.map((w) => ("key" in w ? w.key : w.kind))).toEqual(["send-2", "cancel-2", "cancel-3"]);
  expect(split.afterHours.writes.map((w) => ("key" in w ? w.key : w.kind))).toEqual(["send-1", "placed", "cancel-1"]);

  const regular = groupWithPending(split.regular.orders, split.regular.writes, "005930");
  const afterHours = groupWithPending(split.afterHours.orders, split.afterHours.writes, "005930");
  expect(sideTotal(regular, "buy")).toEqual({ quantity: 5, count: 1 });
  expect(sideTotal(regular, "sell")).toEqual({ quantity: 0, count: 0 });
  expect(sideTotal(afterHours, "sell")).toEqual({ quantity: 3, count: 1 });
  expect(sideTotal(afterHours, "buy")).toEqual({ quantity: 4, count: 1 });
});

test("목록에서 사라진 시간외 주문의 취소·사라짐 쓰기도 시간외 표식으로 시간외에 남고 정규로 새지 않는다", () => {
  const writes: PendingWrite[] = [
    { kind: "canceling", key: "cancel-1", code: "005930", since: 1, orderNo: "0000003", afterHours: "post" },
    { kind: "gone", code: "005930", since: 1, orderNo: "0000004", afterHours: "post" },
    { kind: "canceling", key: "cancel-2", code: "005930", since: 1, orderNo: "0000001" },
  ];
  const split = splitAfterHours([order("0000001", "buy", 71_000, 5)], writes);
  expect(split.afterHours.writes.map((w) => ("key" in w ? w.key : w.kind))).toEqual(["cancel-1", "gone"]);
  expect(split.regular.writes.map((w) => ("key" in w ? w.key : w.kind))).toEqual(["cancel-2"]);
});

test("정정할 수 있는 주문은 시간외가 아닌 주문이다", () => {
  expect(isAmendableOrder(order("0000001", "buy", 71_000, 5))).toBe(true);
  expect(isAmendableOrder(afterHoursOrder("0000003", "sell", 3))).toBe(false);
});

test("openOrderPriceText는 시간외에는 종가를, 아니면 호출처가 정한 모양의 가격을 준다", () => {
  expect(openOrderPriceText(order("0000001", "buy", 71_000, 5))).toBe("71,000원");
  expect(openOrderPriceText(order("0000001", "buy", 71_000, 5), (price) => String(price))).toBe("71000");
  expect(openOrderPriceText(afterHoursOrder("0000003", "sell", 3), (price) => String(price))).toBe("종가");
});
